use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::{
    error::ErrorCode, EventQueueAccount, EventQueueEntry, GlobalConfig, Market, QueueHeader,
    RequestItem, RequestQueueAccount, Slab,
};

/// Number of price levels each side of the book can hold.
pub const SLAB_CAPACITY: usize = 64;
/// The system program only permits 10 KiB of data increase per instruction, so
/// every account created here has to stay under that budget.
pub const EVENT_QUEUE_CAPACITY: usize = 64;
pub const REQUEST_QUEUE_CAPACITY: usize = 128;

#[derive(Accounts)]
pub struct InitializeMarket<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,

    #[account(
        init,
        payer = signer,
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref(),
        ],
        bump,
        space =  Market::INIT_SPACE + Market::DISCRIMINATOR.len()
    )]
    pub market: Account<'info, Market>,

    #[account(
        seeds = [b"config"],
        bump = config.config_bump
    )]
    pub config: Account<'info, GlobalConfig>,

    pub base_mint: InterfaceAccount<'info, Mint>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = signer,
        space = 8 + std::mem::size_of::<QueueHeader>() + (REQUEST_QUEUE_CAPACITY * std::mem::size_of::<RequestItem>()),
        seeds = [
            b"request_queue",
            market.key().as_ref(),
        ],
        bump,
    )]
    pub request_queue: AccountLoader<'info, RequestQueueAccount>,

    #[account(
        init,
        payer = signer,
        space = 8 + std::mem::size_of::<QueueHeader>() + (EVENT_QUEUE_CAPACITY * std::mem::size_of::<EventQueueEntry>()),
        seeds = [
            b"event_queue",
            market.key().as_ref(),
        ],
        bump,
    )]
    pub event_queue: AccountLoader<'info, EventQueueAccount>,

    /// CHECK: raw orderbook slab owned by this program.
    #[account(
        init,
        payer = signer,
        space = 8 + std::mem::size_of::<SlabHeader>() + SLAB_CAPACITY * NODE_SIZE,
        seeds = [
            b"bids",
            market.key().as_ref(),
        ],
        bump,
    )]
    pub bids: UncheckedAccount<'info>,

    /// CHECK: raw orderbook slab owned by this program.
    #[account(
        init,
        payer = signer,
        space = 8 + std::mem::size_of::<SlabHeader>() + SLAB_CAPACITY * NODE_SIZE,
        seeds = [
            b"asks",
            market.key().as_ref(),
        ],
        bump,
    )]
    pub asks: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

use crate::state::slab_tree::{SlabHeader, NODE_SIZE};

/// `#[account(zero_copy)]` accounts carry an 8-byte discriminator, but Anchor's
/// `init` does not write it for `AccountLoader`s (it only asserts it is zero).
/// Every later `load_mut` checks it, so we stamp it once the layout is set.
pub fn seal_zero_copy<T: anchor_lang::Discriminator>(info: &AccountInfo) -> Result<()> {
    let mut data = info.try_borrow_mut_data()?;
    let disc = T::DISCRIMINATOR;
    data[..disc.len()].copy_from_slice(disc);
    Ok(())
}

pub fn initialize_market(
    ctx: Context<InitializeMarket>,
    pair: String,
    oracle_price_feed: Pubkey,
    funding_rate: i64,
    funding_clamp: i64,
    initial_margin_rate: u64,
    maintainence_margin: u64,
    base_mint: Pubkey,
    quote_mint: Pubkey,
    base_lot_size: u64,
    quote_lot_size: u64,
    max_leverage_bps: u64,
    circuit_breaker_bps: u64,
    max_open_interest: u64,
    max_position_notional: u64,
) -> Result<()> {
    require!(!ctx.accounts.config.pause, ErrorCode::ProtocolPaused);

    // The stored mint parameters must be the mint accounts used for PDA
    // derivation — otherwise later handlers disagree about this market.
    require_keys_eq!(base_mint, ctx.accounts.base_mint.key(), ErrorCode::MintMismatch);
    require_keys_eq!(quote_mint, ctx.accounts.quote_mint.key(), ErrorCode::MintMismatch);

    // Margin rates are stored in basis points (500 == 5%).
    require!(
        maintainence_margin > 0
            && initial_margin_rate < crate::risk::BPS_DENOMINATOR
            && maintainence_margin < initial_margin_rate,
        ErrorCode::InvalidMarginConfig
    );
    // Sandbox parameters. A market may never advertise less than 1x, and a
    // zero circuit breaker means "disabled" (major markets).
    require!(max_leverage_bps >= 10_000, ErrorCode::InvalidMarginConfig);
    // Sanity bound for oracle markets sharing the global vault: no listing
    // may advertise more than 50x (our majors run at 10x or below).
    if oracle_price_feed != Pubkey::default() {
        require!(max_leverage_bps <= 500_000, ErrorCode::InvalidMarginConfig);
    }

    // A zero feed means the market is order-book priced: the creator seeds
    // both sides and the last trade is the mark. Those listings are forced
    // into the pre-market sandbox (at most 2x, breaker always on) because no
    // external oracle bounds the price.
    if oracle_price_feed == Pubkey::default() {
        require!(
            max_leverage_bps <= 20_000,
            ErrorCode::InvalidMarginConfig
        );
        require!(
            circuit_breaker_bps > 0 && circuit_breaker_bps <= 2_000,
            ErrorCode::InvalidMarginConfig
        );
    }

    // Funding clamp: fraction of notional per interval, scaled 1e6 (0
    // disables). The initial rate is inert until the first processed order
    // reprices it, but must still be sane.
    require!(
        funding_clamp >= 0 && funding_clamp <= crate::MAX_FUNDING_RATE_SCALED,
        ErrorCode::InvalidMarginConfig
    );
    require!(
        funding_rate
            .checked_abs()
            .map(|rate| rate <= crate::MAX_FUNDING_RATE_SCALED)
            .unwrap_or(false),
        ErrorCode::InvalidMarginConfig
    );

    // Risk caps are mandatory on new listings: a permissionless market may not
    // opt out of the guardrail that protects the shared vault. A per-trader
    // cap larger than the market cap is nonsensical.
    require!(
        max_open_interest > 0 && max_position_notional > 0,
        ErrorCode::InvalidMarginConfig
    );
    require!(
        max_position_notional <= max_open_interest,
        ErrorCode::InvalidMarginConfig
    );
    let (oi_ceiling, position_ceiling) = if oracle_price_feed == Pubkey::default() {
        (
            crate::BOOK_MAX_OPEN_INTEREST_NOTIONAL,
            crate::BOOK_MAX_POSITION_NOTIONAL,
        )
    } else {
        (
            crate::MAX_OPEN_INTEREST_NOTIONAL,
            crate::MAX_POSITION_NOTIONAL,
        )
    };
    require!(
        max_open_interest <= oi_ceiling && max_position_notional <= position_ceiling,
        ErrorCode::InvalidMarginConfig
    );

    let mut bids_slab = ctx.accounts.bids.try_borrow_mut_data()?;
    let mut asks_slab = ctx.accounts.asks.try_borrow_mut_data()?;
    Slab::initialize(&mut bids_slab)?;
    Slab::initialize(&mut asks_slab)?;

    {
        let mut request_queue = ctx.accounts.request_queue.load_init()?;
        request_queue.initialize(REQUEST_QUEUE_CAPACITY as u64);
    }
    seal_zero_copy::<RequestQueueAccount>(&ctx.accounts.request_queue.to_account_info())?;

    {
        let mut event_queue = ctx.accounts.event_queue.load_init()?;
        event_queue.initialize(EVENT_QUEUE_CAPACITY as u64);
    }
    seal_zero_copy::<EventQueueAccount>(&ctx.accounts.event_queue.to_account_info())?;

    let market = &mut ctx.accounts.market;

    market.sequence = 0;
    market.asks = ctx.accounts.asks.key();
    market.bids = ctx.accounts.bids.key();
    market.asks_bump = ctx.bumps.asks;
    market.bids_bump = ctx.bumps.bids;
    market.request_queue = ctx.accounts.request_queue.key();
    market.event_queue = ctx.accounts.event_queue.key();
    market.oracle_price_feed = oracle_price_feed;
    market.pair = pair;
    market.funding_rate = funding_rate;
    market.funding_clamp = funding_clamp;
    market.funding_interval = crate::FUNDING_INTERVAL_HOURS; // hours
    market.last_funding_time = 0;
    market.cummulative_funding_rate = 0;
    market.current_funding_velocity = 0;
    market.open_interest = 0;
    market.base_mint = base_mint;
    market.quote_lot_size = quote_lot_size;
    market.base_lot_size = base_lot_size;
    market.quote_mint = quote_mint;
    market.maintainence_margin = maintainence_margin;
    market.initial_margin_rate = initial_margin_rate;
    market.last_oracle_price = 0;
    market.last_price = 0;
    market.last_traded_ts = 0;
    market.event_queue_bump = ctx.bumps.event_queue;
    market.request_queue_bump = ctx.bumps.request_queue;
    market.market_bump = ctx.bumps.market;
    market.max_leverage_bps = max_leverage_bps;
    market.circuit_breaker_bps = circuit_breaker_bps;
    market.max_open_interest = max_open_interest;
    market.max_position_notional = max_position_notional;
    market.status = crate::MarketStatus::Active;

    Ok(())
}
