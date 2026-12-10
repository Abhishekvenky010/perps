use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::oracle;
use crate::risk;
use crate::{error::ErrorCode, GlobalConfig, Market, PositionStatus, UserAccount, UserPosition};

/// Share of the liquidation penalty paid to the keeper that cranks it.
pub const KEEPER_SHARE_BPS: u64 = 5_000;

#[derive(Accounts)]
pub struct LiquidatePosition<'info> {
    #[account(mut)]
    pub liquidator: Signer<'info>,

    /// The trader whose position is being liquidated.
    /// CHECK: only used as a seed for the user PDAs.
    pub user: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [b"user_account", user.key().as_ref()],
        bump = user_account.bump,
    )]
    pub user_account: Account<'info, UserAccount>,

    #[account(
        mut,
        seeds = [
            b"user_position",
            user.key().as_ref(),
            market.key().as_ref()
        ],
        bump = user_position.bump,
        constraint = user_position.owner == user.key() @ ErrorCode::InvalidOwner,
    )]
    pub user_position: Account<'info, UserPosition>,

    #[account(
        mut,
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref(),
        ],
        bump = market.market_bump,
    )]
    pub market: Account<'info, Market>,

    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(address = market.base_mint @ ErrorCode::MintMismatch)]
    pub base_mint: InterfaceAccount<'info, Mint>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    /// CHECK: validated in `oracle::read_price` against the Pyth program owners.
    pub price_update: UncheckedAccount<'info>,

    #[account(
        mut,
        address = config.insurance_fund @ ErrorCode::IncorrectVault,
    )]
    pub insurance_fund: InterfaceAccount<'info, TokenAccount>,

    /// Protocol vault that pays out the keeper bounty and the fund share.
    #[account(
        mut,
        address = config.vault @ ErrorCode::IncorrectVault,
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    /// Keeper's quote-token account; receives the liquidation bounty.
    #[account(
        mut,
        associated_token::authority = liquidator,
        associated_token::mint = quote_mint,
    )]
    pub liquidator_token_account: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn liquidate_position(ctx: Context<LiquidatePosition>) -> Result<()> {
    let market = &mut ctx.accounts.market;
    let position = &mut ctx.accounts.user_position;
    let user_account = &mut ctx.accounts.user_account;
    let total_before = user_account.total_collateral;

    require!(position.quantity != 0, ErrorCode::NothingToClose);
    require_keys_eq!(
        user_account.owner,
        ctx.accounts.user.key(),
        ErrorCode::InvalidOwner
    );

    let is_book_priced = market.oracle_price_feed == Pubkey::default();
    let mark = if is_book_priced {
        // No external oracle: the last traded price is the mark. A position
        // cannot exist without a fill, so this is always set.
        require!(market.last_price > 0, ErrorCode::InvalidPrice);
        market.last_price
    } else {
        let mark = oracle::read_price(
            &ctx.accounts.price_update.to_account_info(),
            market.oracle_price_feed.to_bytes(),
        )?;
        // Do not store as last_oracle_price: liquidations must not
        // re-anchor the circuit-breaker reference for new exposure.
        mark
    };

    // Settle accrued funding first: a long that already owes funding is
    // closer to (or past) liquidation, and the keeper must not inherit the
    // unpaid balance. Mirrored into total_collateral like every settlement.
    market.advance_funding_index(Clock::get()?.unix_timestamp as i128)?;
    let funding_delta = position.settle_funding(market.cummulative_funding_rate);
    if funding_delta != 0 {
        user_account.total_collateral = (user_account.total_collateral as i128)
            .checked_add(funding_delta)
            .ok_or(error!(ErrorCode::AdditionOverflow))?
            .max(0) as u64;
    }

    let notional = risk::notional(position.quantity, mark)?;
    let pnl = risk::unrealized_pnl(position.quantity, position.avg_entry_price, mark)?;

    require!(
        risk::is_liquidatable(
            position.collateral,
            position.quantity,
            position.avg_entry_price,
            mark,
            market.maintainence_margin,
        )?,
        ErrorCode::PositionHealthy
    );

    // Realise at the oracle mark. Isolated margin means the trader can lose at
    // most the margin posted on this position.
    let equity = risk::equity(position.collateral, pnl)?;
    let equity_capped: u64 = if equity > 0 { equity as u64 } else { 0 };

    let fee = risk::liquidation_fee(notional, ctx.accounts.config.liquidation_fee_rate as u64)?;
    let fee_due = fee.max(0) as u64;
    let (fee_taken, fee_from_insurance) = if equity > 0 {
        (
            fee_due
                .min(equity_capped)
                .min(ctx.accounts.vault.amount),
            false,
        )
    } else {
        // Underwater: no equity left to charge, so the keeper bounty is
        // paid from the insurance fund. Without this, closing bad debt
        // pays nobody and underwater positions would sit forever.
        (fee_due.min(ctx.accounts.insurance_fund.amount), true)
    };
    let keeper_fee = (fee_taken as u128)
        .checked_mul(KEEPER_SHARE_BPS as u128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(risk::BPS_DENOMINATOR as u128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))? as u64;
    let insurance_fee = fee_taken.saturating_sub(keeper_fee);
    let returned = equity_capped.saturating_sub(fee_taken);

    let released_collateral = position.collateral;

    let config_seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.config_bump]];
    let signer: &[&[&[u8]]] = &[config_seeds];

    // Pay the keeper first, then the insurance fund.
    if keeper_fee > 0 {
        let cpi_accounts = TransferChecked {
            from: if fee_from_insurance {
                ctx.accounts.insurance_fund.to_account_info()
            } else {
                ctx.accounts.vault.to_account_info()
            },
            mint: ctx.accounts.quote_mint.to_account_info(),
            to: ctx.accounts.liquidator_token_account.to_account_info(),
            authority: ctx.accounts.config.to_account_info(),
        };
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer,
            ),
            keeper_fee,
            ctx.accounts.quote_mint.decimals,
        )?;
    }

    // When the fee came out of the insurance fund, its share simply stays
    // there — no self-transfer.
    if insurance_fee > 0 && !fee_from_insurance {
        let cpi_accounts = TransferChecked {
            from: ctx.accounts.vault.to_account_info(),
            mint: ctx.accounts.quote_mint.to_account_info(),
            to: ctx.accounts.insurance_fund.to_account_info(),
            authority: ctx.accounts.config.to_account_info(),
        };
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer,
            ),
            insurance_fee,
            ctx.accounts.quote_mint.decimals,
        )?;
    }

    // Insurance backstop: in an underwater liquidation the position owed
    // more than its margin (`shortfall` below zero equity). Move what the
    // fund can cover — after the senior keeper fee — into the vault, so
    // winner claims are actually backed by tokens. Any remainder stays
    // uncovered bad debt (tracked off-chain by scripts/solvency.ts; a
    // future ADL increment haircuts winning positions to absorb it).
    let shortfall = (-equity).max(0);
    let insurance_after_fees = if fee_from_insurance {
        ctx.accounts.insurance_fund
            .amount
            .saturating_sub(keeper_fee)
    } else {
        ctx.accounts.insurance_fund.amount
    };
    let cover = risk::insurance_cover(shortfall, insurance_after_fees);
    if cover > 0 {
        let cpi_accounts = TransferChecked {
            from: ctx.accounts.insurance_fund.to_account_info(),
            mint: ctx.accounts.quote_mint.to_account_info(),
            to: ctx.accounts.vault.to_account_info(),
            authority: ctx.accounts.config.to_account_info(),
        };
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                signer,
            ),
            cover,
            ctx.accounts.quote_mint.decimals,
        )?;
        msg!(
            "insurance backstop: covered {} of {} shortfall ({} uncovered)",
            cover,
            shortfall,
            shortfall - cover as i128
        );
    }

    // Record whatever the fund could not absorb as uncovered bad debt. This
    // counter is the verifiable bound a future ADL increment may draw down;
    // saturating so an extreme gap can never brick the liquidation itself.
    let uncovered = shortfall - cover as i128;
    if uncovered > 0 {
        let add = u64::try_from(uncovered).unwrap_or(u64::MAX);
        ctx.accounts.config.uncovered_bad_debt = ctx
            .accounts
            .config
            .uncovered_bad_debt
            .saturating_add(add);
        msg!(
            "uncovered bad debt: {} (cumulative {})",
            add,
            ctx.accounts.config.uncovered_bad_debt
        );
    }

    // Accounting: the position's margin leaves `total_collateral`, whatever the
    // trader keeps (after fees) becomes spendable.
    user_account.total_collateral = user_account
        .total_collateral
        .saturating_sub(released_collateral)
        .checked_add(returned)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;
    user_account.available_collateral = user_account
        .available_collateral
        .checked_add(returned)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;
    ctx.accounts.config.total_claims = risk::apply_claims_delta(
        ctx.accounts.config.total_claims,
        user_account.total_collateral as i128 - total_before as i128,
    );

    // Liquidating removes the position's long exposure (a short liquidation
    // leaves long OI unchanged).
    market.apply_open_interest(risk::long_delta(position.quantity, 0));

    position.quantity = 0;
    position.collateral = 0;
    position.avg_entry_price = 0;
    position.status = PositionStatus::Active;
    position.last_cumulative_funding_rate = market.cummulative_funding_rate;

    emit!(PositionLiquidated {
        market: market.key(),
        owner: user_account.owner,
        liquidator: ctx.accounts.liquidator.key(),
        mark_price: mark,
        notional: notional as u64,
        pnl: pnl as i64,
        keeper_fee,
        insurance_fee,
        returned,
    });

    Ok(())
}

#[event]
pub struct PositionLiquidated {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub liquidator: Pubkey,
    pub mark_price: u64,
    pub notional: u64,
    pub pnl: i64,
    pub keeper_fee: u64,
    pub insurance_fee: u64,
    pub returned: u64,
}
