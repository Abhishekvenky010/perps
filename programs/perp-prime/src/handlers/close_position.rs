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
        mut,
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
    // Actual total_claims delta for the aggregate counter, measured across
    // the funding settlement + close accounting below (clamps included).
    let total_before = user_account.total_collateral;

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

    // Settle accrued funding before sizing the payout: closing must not be a
    // way to dodge a funding payment (or forfeit a receipt). The delta is
    // mirrored into total_collateral; the accounting below then removes the
    // post-settlement position collateral exactly as before.
    market.advance_funding_index(Clock::get()?.unix_timestamp as i128)?;
    let funding_delta = position.settle_funding(market.cummulative_funding_rate);
    if funding_delta != 0 {
        user_account.total_collateral = (user_account.total_collateral as i128)
            .checked_add(funding_delta)
            .ok_or(error!(ErrorCode::AdditionOverflow))?
            .max(0) as u64;
    }

    let notional = risk::notional(position.quantity, mark)?;
    let unrealized_pnl = risk::unrealized_pnl(position.quantity, position.avg_entry_price, mark)?;
    let pnl = settle_pnl(is_book_priced, unrealized_pnl);
    if pnl != unrealized_pnl {
        msg!(
            "book-priced close: {} of profit not realised; exit through the book to take it",
            unrealized_pnl - pnl
        );
    }

    let equity = risk::equity(position.collateral, pnl)?;
    let returned: u64 = if equity > 0 { equity as u64 } else { 0 };

    let released_collateral = position.collateral;

    // Closing the position removes its contribution to one-sided open
    // interest. A short close leaves long OI unchanged, which `long_delta`
    // handles by construction.
    market.apply_open_interest(risk::long_delta(position.quantity, 0));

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
    ctx.accounts.config.total_claims = risk::apply_claims_delta(
        ctx.accounts.config.total_claims,
        user_account.total_collateral as i128 - total_before as i128,
    );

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

/// PnL a synchronous close may settle.
///
/// Book-priced markets mark at `last_price`, which a trade can walk. Realising
/// a profit from that price is how the shared vault was drained, so a
/// synchronous close only passes through losses. Winning positions must exit
/// through the book, where `consume_event::profit_caps` bounds the payout by
/// the counterparty's collateral. Oracle-priced markets settle in full: their
/// mark cannot be moved by a cheap trade.
fn settle_pnl(is_book_priced: bool, pnl: i128) -> i128 {
    if is_book_priced && pnl > 0 {
        0
    } else {
        pnl
    }
}

#[cfg(test)]
mod tests {
    use super::settle_pnl;

    #[test]
    fn book_market_close_cannot_realise_profit() {
        assert_eq!(settle_pnl(true, 1_000), 0);
    }

    #[test]
    fn book_market_close_still_charges_losses() {
        assert_eq!(settle_pnl(true, -1_000), -1_000);
    }

    #[test]
    fn oracle_market_close_realises_pnl_in_full() {
        assert_eq!(settle_pnl(false, 1_000), 1_000);
        assert_eq!(settle_pnl(false, -1_000), -1_000);
    }
}
