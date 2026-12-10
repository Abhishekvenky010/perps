use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::oracle;
use crate::risk;
use crate::{
    error::ErrorCode, GlobalConfig, Market, OpenOrdersAccount, Order, OrderPosition, OrderSide,
    OrderStatus, OrderType, PositionStatus, RequestItem, RequestQueueAccount, UserAccount,
    UserPosition,
};

#[derive(Accounts)]
#[instruction(pair: String)]
pub struct PlacePerpOrder<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    pub base_mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref(),
        ],
        bump = market.market_bump,
        constraint = market.base_mint == base_mint.key() @ ErrorCode::MintMismatch,
        constraint = market.quote_mint == quote_mint.key() @ ErrorCode::MintMismatch,
    )]
    pub market: Account<'info, Market>,

    // The user's main "bank" account.
    #[account(
        mut,
        seeds = [b"user_account", owner.key().as_ref()],
        bump = user_account.bump,
        has_one = owner @ ErrorCode::InvalidOwner,
    )]
    pub user_account: Account<'info, UserAccount>,

    #[account(
        init_if_needed,
        payer = owner,
        seeds = [
            b"user_position",
            owner.key().as_ref(),
            market.key().as_ref()
        ],
        bump,
        space = UserPosition::DISCRIMINATOR.len() + UserPosition::INIT_SPACE,
    )]
    pub user_position: Account<'info, UserPosition>,

    #[account(
        mut,
        seeds = [
            b"open_orders",
            owner.key().as_ref(),
            market.key().as_ref()
        ],
        bump,
        has_one = owner @ ErrorCode::InvalidOwner,
        has_one = market,
    )]
    pub open_orders_account: AccountLoader<'info, OpenOrdersAccount>,

    #[account(
        mut,
        seeds = [
            b"request_queue",
            market.key().as_ref(),
        ],
        bump = market.request_queue_bump,
    )]
    pub request_queue: AccountLoader<'info, RequestQueueAccount>,

    /// CHECK: validated in `oracle::read_price` against the Pyth program owners.
    pub price_update: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn place_perp_order(
    ctx: Context<PlacePerpOrder>,
    _pair: String,
    limit_price: u64,
    quantity: u64,
    side: OrderSide,
    position: OrderPosition,
    margin: u64,
    order_type: OrderType,
    client_order_id: u64,
) -> Result<()> {
    require!(!ctx.accounts.config.pause, ErrorCode::ProtocolPaused);

    require!(quantity > 0, ErrorCode::InvalidOrderQuantity);
    // Quantity is later cast to i64 for notional/fill math. Cap it at the
    // i64 range so a huge u64 quantity cannot wrap to a tiny/negative
    // notional while the slab order carries the full amount.
    require!(quantity <= i64::MAX as u64, ErrorCode::InvalidOrderQuantity);

    // A bid must open/add a long and an ask must open/add a short. This keeps
    // the `position` field from disagreeing with the book side.
    match side {
        OrderSide::BID => require!(position == OrderPosition::LONG, ErrorCode::InvalidOrderSide),
        OrderSide::ASK => require!(position == OrderPosition::SHORT, ErrorCode::InvalidOrderSide),
    }

    let is_book_priced = ctx.accounts.market.oracle_price_feed == Pubkey::default();

    // Validate the limit before it can be used as the fallback reference.
    if matches!(order_type, OrderType::LimitOrder) {
        require!(limit_price > 0, ErrorCode::InvalidPrice);
    }
    require!(
        !(is_book_priced && matches!(order_type, OrderType::MarketOrder)),
        ErrorCode::OracleRequired
    );

    let mark = if is_book_priced {
        // No external oracle: the last trade is the mark. Before the first
        // trade the creator's own limit is the only reference, so margin is
        // sized against it.
        if ctx.accounts.market.last_price > 0 {
            ctx.accounts.market.last_price
        } else {
            limit_price
        }
    } else {
        oracle::read_price(
            &ctx.accounts.price_update.to_account_info(),
            ctx.accounts.market.oracle_price_feed.to_bytes(),
        )?
    };

    let user_account = &mut ctx.accounts.user_account;
    let market = &mut ctx.accounts.market;
    let user_position = &mut ctx.accounts.user_position;

    // Risk guardrails are evaluated before any state moves. `position_after`
    // assumes the whole order fills, which is the worst case for both caps.
    let signed_qty: i64 = match side {
        OrderSide::BID => quantity as i64,
        OrderSide::ASK => 0i64
            .checked_sub(quantity as i64)
            .ok_or(error!(ErrorCode::MathError))?,
    };
    let position_before = user_position.quantity;
    let position_after = position_before
        .checked_add(signed_qty)
        .ok_or(error!(ErrorCode::MathError))?;

    // Close-only listings accept only orders that shrink this trader's
    // exposure. Resting orders placed while active can still drain; use the
    // global pause to stop matching entirely.
    if !market.is_active() {
        require!(
            risk::is_reducing(position_before, position_after),
            ErrorCode::MarketNotActive
        );
    }

    // Per-trader notional cap. Zero means unlimited, which only happens on
    // accounts migrated from the pre-cap layout until the admin tunes them.
    require!(
        !risk::exceeds_position_cap(
            position_after,
            mark,
            market.max_position_notional
        )?,
        ErrorCode::MaxPositionExceeded
    );

    // Open-interest cap. Charge the worst-case long-interest increase from
    // this order; reducing orders can never add OI and always pass.
    require!(
        !risk::exceeds_oi_cap(
            market.open_interest,
            risk::long_delta(position_before, position_after),
            mark,
            market.max_open_interest
        )?,
        ErrorCode::MaxOpenInterestExceeded
    );

    // Limit orders conventionally improve on the mark; guard against obviously
    // bogus prices that could otherwise be used to open with no margin.
    let book_price = match order_type {
        OrderType::LimitOrder => limit_price,
        OrderType::MarketOrder => mark,
    };

    // Pre-market sandbox: one oracle step may not move further than the
    // configured band. This pauses *new exposure* without touching the book;
    // cancels and liquidations stay executable. Book-priced markets are
    // checked against the actual print in `process_request`, where the maker
    // price (the trade price) is known.
    if !is_book_priced
        && risk::circuit_breaker_tripped(
            market.last_oracle_price,
            mark,
            market.circuit_breaker_bps,
        )
    {
        msg!(
            "circuit breaker: mark {} vs last {} exceeds {} bps",
            mark,
            market.last_oracle_price,
            market.circuit_breaker_bps
        );
        return Err(error!(ErrorCode::CircuitBreakerTripped));
    }

    if !is_book_priced {
        market.last_oracle_price = mark;
    }

    // Initial-margin check: notional * initial_margin_rate (bps). An ask
    // fills at the *bid's* price, which can be far above the ask limit, so
    // asks are margined at max(limit, mark) — never at a giveaway limit
    // against a much higher mark. (A bid fills at or below its limit, so
    // the limit is already its worst case.)
    let margin_price = match side {
        OrderSide::ASK => book_price.max(mark),
        OrderSide::BID => book_price,
    };
    let notional = risk::notional(quantity as i64, margin_price)?;
    let required_margin = risk::initial_requirement(notional, market.initial_margin_rate)?;
    require!(required_margin > 0, ErrorCode::InvalidOrderQuantity);
    require!(margin as i128 >= required_margin, ErrorCode::InvalidLeverage);

    // Sandbox leverage cap, computed against the mark rather than the limit
    // price so an aggressive limit cannot disguise real leverage.
    let mark_notional = risk::notional(quantity as i64, mark)?;
    let leverage_bps = (mark_notional as u128)
        .checked_mul(risk::BPS_DENOMINATOR as u128)
        .ok_or(error!(ErrorCode::MathError))?
        .checked_div(margin as u128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))?;
    require!(
        leverage_bps <= market.max_leverage_bps as u128,
        ErrorCode::MaxLeverageExceeded
    );

    require!(
        user_account.available_collateral >= margin,
        ErrorCode::InsufficientCollateral
    );

    // Lazily create / hydrate the position account.
    if user_position.owner == Pubkey::default() {
        user_position.owner = ctx.accounts.owner.key();
        user_position.market = market.key();
        user_position.quantity = 0;
        user_position.collateral = 0;
        user_position.avg_entry_price = 0;
        user_position.last_cumulative_funding_rate = market.cummulative_funding_rate;
        user_position.status = PositionStatus::Active;
        user_position.bump = ctx.bumps.user_position;
    }

    // Move margin from spendable to locked.
    user_account.available_collateral = user_account
        .available_collateral
        .checked_sub(margin)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
    user_account.locked_collateral = user_account
        .locked_collateral
        .checked_add(margin)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;

    market.sequence = market
        .sequence
        .checked_add(1)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;
    let order_id = ((book_price as u128) << 64) | (market.sequence as u128);

    let mut open_orders_account = ctx.accounts.open_orders_account.load_mut()?;
    // Reject a duplicate live client order id: cancels address orders by
    // client id, so two live orders sharing one makes cancel ambiguous.
    if client_order_id != 0 {
        let duplicate = open_orders_account
            .orders
            .iter()
            .zip(open_orders_account.client_order_ids.iter())
            .any(|(o, cid)| o.get_status() != OrderStatus::FREE && *cid == client_order_id);
        require!(!duplicate, ErrorCode::OrderIdMismatch);
    }
    let free_slot_index = open_orders_account.find_free_slot()?;

    open_orders_account.orders[free_slot_index] = Order::new(
        OrderStatus::PENDING,
        side,
        order_type,
        position,
        false,
        quantity,
        order_id,
        client_order_id,
        margin,
        book_price,
    );
    open_orders_account.client_order_ids[free_slot_index] = client_order_id;

    let request_item = RequestItem {
        request_type: 0,
        order_type: order_type as u8,
        order_side: side as u8,
        position: position as u8,
        padding0: [0; 4],
        quantity,
        user: ctx.accounts.owner.key(),
        order_id,
    };

    let mut request_queue_data = ctx.accounts.request_queue.load_mut()?;
    request_queue_data.push(&request_item)?;

    msg!(
        "order queued: {} {} @ {} margin {}",
        if side == OrderSide::BID { "long" } else { "short" },
        quantity,
        book_price,
        margin
    );

    Ok(())
}
