use anchor_lang::prelude::*;

use crate::oracle;
use crate::risk;
use anchor_spl::token_interface::Mint;

use crate::{error::ErrorCode, GlobalConfig, Market, PositionStatus, UserAccount, UserPosition};

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        seeds = [b"user_account", owner.key().as_ref()],
        bump = user_account.bump,
        has_one = owner @ ErrorCode::InvalidOwner,
    )]
    pub user_account: Account<'info, UserAccount>,

    #[account(
        mut,
        seeds = [
            b"user_position",
            owner.key().as_ref(),
            market.key().as_ref()
        ],
        bump = user_position.bump,
        has_one = owner @ ErrorCode::InvalidOwner,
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

    #[account(address = market.base_mint @ ErrorCode::MintMismatch)]
    pub base_mint: InterfaceAccount<'info, Mint>,

    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    /// CHECK: validated in `oracle::read_price` against the Pyth program owners.
    pub price_update: UncheckedAccount<'info>,
}

/// Market-close a position at the Pyth mark, realising PnL into the trader's
/// spendable balance.
pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
    let market = &mut ctx.accounts.market;
    let position = &mut ctx.accounts.user_position;
    let user_account = &mut ctx.accounts.user_account;

    require!(position.quantity != 0, ErrorCode::NothingToClose);

    let is_book_priced = market.oracle_price_feed == Pubkey::default();
    let mark = if is_book_priced {
        // Book-priced markets settle at the last traded price.
        require!(market.last_price > 0, ErrorCode::InvalidPrice);
        market.last_price
    } else {
        let mark = oracle::read_price(
            &ctx.accounts.price_update.to_account_info(),
            market.oracle_price_feed.to_bytes(),
        )?;
        // Deliberately do not store this as last_oracle_price: closes must
        // not re-anchor the circuit-breaker reference for new exposure.
        mark
    };

    let notional = risk::notional(position.quantity, mark)?;
    let pnl = risk::unrealized_pnl(position.quantity, position.avg_entry_price, mark)?;

    let equity = risk::equity(position.collateral, pnl)?;
    let returned: u64 = if equity > 0 { equity as u64 } else { 0 };

    let released_collateral = position.collateral;

    // Saturating: a prior gap loss may have clamped total_collateral to 0
    // while this position still holds collateral; closing (or being
    // liquidated) must not brick on the ledger invariant break.
    user_account.total_collateral = user_account
        .total_collateral
        .saturating_sub(released_collateral)
        .checked_add(returned)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;
    user_account.available_collateral = user_account
        .available_collateral
        .checked_add(returned)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;

    position.quantity = 0;
    position.collateral = 0;
    position.avg_entry_price = 0;
    position.status = PositionStatus::Active;
    position.last_cumulative_funding_rate = market.cummulative_funding_rate;

    emit!(PositionClosed {
        market: market.key(),
        owner: ctx.accounts.owner.key(),
        mark_price: mark,
        notional: notional as u64,
        pnl: pnl as i64,
        returned,
    });

    Ok(())
}

#[event]
pub struct PositionClosed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub mark_price: u64,
    pub notional: u64,
    pub pnl: i64,
    pub returned: u64,
}
