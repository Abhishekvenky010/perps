use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::{risk, GlobalConfig, Market, UserAccount, UserPosition};

#[derive(Accounts)]
pub struct ApplyAdl<'info> {
    /// Anyone may crank ADL; it pays the caller nothing and is bounded by
    /// the on-chain uncovered-bad-debt counter.
    pub crank: Signer<'info>,

    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref()
        ],
        bump = market.market_bump,
    )]
    pub market: Account<'info, Market>,

    pub base_mint: InterfaceAccount<'info, Mint>,
    pub quote_mint: InterfaceAccount<'info, Mint>,
}

/// Auto-deleveraging: haircut winning positions in one market to absorb
/// recorded uncovered bad debt.
///
/// The caller supplies candidate winners as remaining accounts (each
/// `UserPosition` + its `UserAccount`). For every authentic position PDA in
/// this market holding unrealized profit at the market's stored mark
/// (`last_oracle_price`, or `last_price` for book-priced listings), the
/// handler reduces position collateral and `total_collateral` by
/// `min(profit, collateral, remaining uncovered bad debt)` and decrements
/// the counter by the same amount. Principal collateral is never touched,
/// non-winners are skipped, and the total haircut can never exceed the
/// counter — so a permissionless caller cannot invent a shortfall or
/// grief winners beyond recorded bad debt. No tokens move: this is a
/// ledger-claims reduction that closes the claims-vs-vault gap. Accounts
/// that are not positions in this market (e.g. the paired user accounts)
/// are ignored.
pub fn apply_adl<'info>(
    ctx: Context<'_, '_, 'info, 'info, ApplyAdl<'info>>,
) -> Result<()> {
    let market = &ctx.accounts.market;
    let config = &mut ctx.accounts.config;

    if config.uncovered_bad_debt == 0 {
        msg!("adl: no uncovered bad debt recorded");
        return Ok(());
    }

    let is_book_priced = market.oracle_price_feed == Pubkey::default();
    let mark = if is_book_priced {
        market.last_price
    } else {
        market.last_oracle_price
    };
    if mark == 0 {
        msg!("adl: no stored mark yet, nothing to haircut");
        return Ok(());
    }
    let market_key = market.key();

    let mut remaining_bad_debt = config.uncovered_bad_debt;
    let mut total_haircut: u64 = 0;
    let mut claims_haircut_total: u64 = 0;
    let mut processed: Vec<Pubkey> = Vec::new();

    for info in ctx.remaining_accounts.iter() {
        if remaining_bad_debt == 0 {
            break;
        }

        // Stage 1: read the candidate's fields. Anything that is not a
        // position account (user accounts, duplicates of named accounts)
        // fails deserialization and is skipped.
        let (owner, pos_market, quantity, collateral, entry_price) = {
            let position = match Account::<UserPosition>::try_from(info) {
                Ok(p) => p,
                Err(_) => continue,
            };
            (
                position.owner,
                position.market,
                position.quantity,
                position.collateral,
                position.avg_entry_price,
            )
        };
        if pos_market != market_key || quantity == 0 || owner == Pubkey::default() {
            continue;
        }
        if processed.contains(&owner) {
            continue;
        }
        // The account must be the canonical position PDA for its owner in
        // this market — a caller cannot substitute accounts.
        let (expected_pda, _) = Pubkey::find_program_address(
            &[b"user_position", owner.as_ref(), market_key.as_ref()],
            &crate::ID,
        );
        if expected_pda != info.key() {
            continue;
        }

        let profit = match risk::unrealized_pnl(quantity, entry_price, mark) {
            Ok(p) => p,
            Err(_) => continue,
        };
        let haircut = risk::adl_haircut(profit, collateral, remaining_bad_debt);
        if haircut == 0 {
            continue;
        }

        // The winner's bank account must be supplied alongside to mirror the
        // total_collateral reduction. Skip (don't abort the batch) if absent.
        let (user_account_pda, _) = Pubkey::find_program_address(
            &[b"user_account", owner.as_ref()],
            &crate::ID,
        );
        let user_account_info = match ctx
            .remaining_accounts
            .iter()
            .find(|a| a.key() == user_account_pda)
        {
            Some(acc) => acc,
            None => {
                msg!("adl: user_account missing for {}, skipping", owner);
                continue;
            }
        };

        {
            let mut position = Account::<UserPosition>::try_from(info)?;
            if position.owner != owner || position.market != market_key {
                continue;
            }
            position.collateral = position.collateral.saturating_sub(haircut);
            position.exit(&crate::ID)?;
        }
        {
            let mut user_account = Account::<UserAccount>::try_from(user_account_info)?;
            let before = user_account.total_collateral;
            user_account.total_collateral =
                user_account.total_collateral.saturating_sub(haircut);
            claims_haircut_total += before - user_account.total_collateral;
            user_account.exit(&crate::ID)?;
        }

        processed.push(owner);
        remaining_bad_debt -= haircut;
        total_haircut += haircut;
        msg!(
            "adl: haircut {} from {} (profit {}, collateral {})",
            haircut,
            owner,
            profit,
            collateral
        );
    }

    config.uncovered_bad_debt = remaining_bad_debt;
    config.total_claims = risk::apply_claims_delta(
        config.total_claims,
        -(claims_haircut_total as i128),
    );
    msg!(
        "adl: total haircut {} ; uncovered bad debt remaining {}",
        total_haircut,
        remaining_bad_debt
    );
    Ok(())
}
