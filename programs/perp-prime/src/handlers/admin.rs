use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::{error::ErrorCode, GlobalConfig, Market, MarketStatus};

/// Admin-only account set: the signer must match `GlobalConfig.admin`.
#[derive(Accounts)]
pub struct SetPause<'info> {
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,
}

/// Halt new exposure. Cancels, liquidations, settlements, closes, deposits and
/// withdrawals stay open so users can always de-risk and exit.
pub fn set_pause(ctx: Context<SetPause>, paused: bool) -> Result<()> {
    ctx.accounts.config.pause = paused;
    msg!("protocol paused: {}", paused);
    Ok(())
}

#[derive(Accounts)]
pub struct TransferAdmin<'info> {
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,

    /// Must sign as well, so a typo cannot hand the protocol to an address
    /// nobody controls. The handoff is atomic.
    pub new_admin: Signer<'info>,
}

pub fn transfer_admin(ctx: Context<TransferAdmin>) -> Result<()> {
    let new_admin = ctx.accounts.new_admin.key();
    require_keys_neq!(
        new_admin,
        ctx.accounts.admin.key(),
        ErrorCode::InvalidOwner
    );
    ctx.accounts.config.admin = new_admin;
    msg!("admin transferred to {}", new_admin);
    Ok(())
}

#[derive(Accounts)]
pub struct SetLiquidationFee<'info> {
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,
}

pub fn set_liquidation_fee(ctx: Context<SetLiquidationFee>, fee_bps: u8) -> Result<()> {
    // Hard ceiling: a liquidation penalty above 1% is a product decision, not
    // an operational tweak, and must go through a code/parameter review.
    require!(fee_bps <= 100, ErrorCode::InvalidMarginConfig);
    ctx.accounts.config.liquidation_fee_rate = fee_bps;
    msg!("liquidation fee set to {} bps", fee_bps);
    Ok(())
}

#[derive(Accounts)]
pub struct MigrateMarket<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,

    /// CHECK: raw Market account. The handler validates program ownership,
    /// the Anchor discriminator and the current size before growing it, so it
    /// can be resized even though the old bytes no longer decode as `Market`.
    #[account(mut, owner = crate::ID)]
    pub market: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Grow a `Market` account created before the risk-cap fields existed.
///
/// Appending fields means old accounts are shorter than the new layout, so
/// every typed handler fails to deserialize them until they are grown. Once
/// resized, the account is re-read with the new layout and given conservative
/// default caps, so it never trades uncapped in the window between migration
/// and `set_market_caps`.
///
/// Idempotent: re-running on an already-migrated market preserves its status
/// and any caps an admin has already tuned.
pub fn migrate_market(ctx: Context<MigrateMarket>) -> Result<()> {
    let target = Market::DISCRIMINATOR.len() + Market::INIT_SPACE;
    let info = ctx.accounts.market.to_account_info();

    {
        let data = info.try_borrow_data()?;
        require!(
            data.len() >= Market::DISCRIMINATOR.len()
                && data.starts_with(Market::DISCRIMINATOR),
            ErrorCode::InvalidMarketAccount
        );
        if data.len() > target {
            return Err(error!(ErrorCode::InvalidMarketAccount));
        }
    }

    let grew = info.data_len() < target;
    if grew {
        let rent = Rent::get()?.minimum_balance(target);
        let current = info.lamports();
        if current < rent {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: info.clone(),
                    },
                ),
                rent - current,
            )?;
        }
        info.realloc(target, true)?;
    }

    // Now that the bytes fit, re-read with the new layout to fill the appended
    // fields. Existing fields are untouched by the realloc.
    let mut market = {
        let data = info.try_borrow_data()?;
        Market::try_deserialize(&mut &data[..])?
    };
    let book = market.oracle_price_feed == Pubkey::default();
    if market.max_open_interest == 0 || market.max_position_notional == 0 {
        market.max_open_interest = if book {
            crate::BOOK_MAX_OPEN_INTEREST_NOTIONAL
        } else {
            crate::DEFAULT_MAX_OPEN_INTEREST_NOTIONAL
        };
        market.max_position_notional = if book {
            crate::BOOK_MAX_POSITION_NOTIONAL
        } else {
            crate::DEFAULT_MAX_POSITION_NOTIONAL
        };
    }
    // Only a freshly grown account gets its status reset to Active (the
    // zero-filled byte already decodes as such); re-running migration on a
    // live market must not silently reopen a close-only listing.
    if grew {
        market.status = MarketStatus::Active;
    }

    {
        let mut data = info.try_borrow_mut_data()?;
        market.try_serialize(&mut &mut data[..])?;
    }

    msg!("market migrated to {} bytes", target);
    Ok(())
}

#[derive(Accounts)]
pub struct SetMarketCaps<'info> {
    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,

    #[account(mut)]
    pub market: Account<'info, Market>,
}

/// Tune a market's open-interest and per-trader notional caps.
///
/// Caps are in quote units (USDC, 6 decimals) and may not exceed the same
/// ceilings enforced at listing time. Zero is rejected here: an operator must
/// deliberately pick a number, not silently disable the guardrail.
pub fn set_market_caps(
    ctx: Context<SetMarketCaps>,
    max_open_interest: u64,
    max_position_notional: u64,
) -> Result<()> {
    require!(
        max_open_interest > 0 && max_position_notional > 0,
        ErrorCode::InvalidMarginConfig
    );
    require!(
        max_position_notional <= max_open_interest,
        ErrorCode::InvalidMarginConfig
    );

    let market = &mut ctx.accounts.market;
    let (oi_ceiling, position_ceiling) = if market.oracle_price_feed == Pubkey::default() {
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

    market.max_open_interest = max_open_interest;
    market.max_position_notional = max_position_notional;
    msg!(
        "market caps: OI {} / position {} (quote units)",
        max_open_interest,
        max_position_notional
    );
    Ok(())
}

#[derive(Accounts)]
pub struct SetMarketStatus<'info> {
    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,

    #[account(mut)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct SetFundingConfig<'info> {
    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,

    #[account(mut)]
    pub market: Account<'info, Market>,
}

/// Set a market's funding clamp (fraction of notional per interval, scaled
/// 1e6; 0 disables) and interval (hours, 1..=24).
///
/// Also used to bring pre-funding legacy markets — whose stored clamp is in
/// old price units — onto the current convention after migration. The live
/// rate is re-clamped and the velocity repriced off the last stored oracle
/// observation so the change takes effect immediately.
pub fn set_funding_config(
    ctx: Context<SetFundingConfig>,
    funding_clamp: i64,
    funding_interval_hours: u8,
) -> Result<()> {
    require!(
        funding_clamp >= 0 && funding_clamp <= crate::MAX_FUNDING_RATE_SCALED,
        ErrorCode::InvalidMarginConfig
    );
    require!(
        (1..=24).contains(&funding_interval_hours),
        ErrorCode::InvalidMarginConfig
    );

    let market = &mut ctx.accounts.market;
    market.funding_clamp = funding_clamp;
    market.funding_interval = funding_interval_hours;
    market.funding_rate = market.funding_rate.clamp(-funding_clamp, funding_clamp);
    market.current_funding_velocity = crate::risk::funding_velocity(
        market.funding_rate,
        market.last_oracle_price,
        market.funding_interval,
    );
    msg!(
        "market funding: clamp {} interval {}h rate {}",
        funding_clamp,
        funding_interval_hours,
        market.funding_rate
    );
    Ok(())
}

/// Move a listing between `Active` and `CloseOnly`.
///
/// Close-only blocks new orders at placement but lets already-resting orders
/// drain and keeps closes/liquidations/settlements open. Use the global pause
/// when matching itself must stop.
pub fn set_market_status(ctx: Context<SetMarketStatus>, status: MarketStatus) -> Result<()> {
    ctx.accounts.market.status = status;
    msg!("market status: {:?}", status);
    Ok(())
}

/// Byte offset of `GlobalConfig.admin` in the serialized account:
/// discriminator (8) + vault/vault_mint/insurance_fund (96) + two u8 fields.
const CONFIG_ADMIN_OFFSET: usize = 106;

/// Read the admin pubkey out of a possibly legacy-layout config account.
/// Returns `None` if the account is too short to contain it.
fn read_config_admin(data: &[u8]) -> Option<Pubkey> {
    let bytes = data.get(CONFIG_ADMIN_OFFSET..CONFIG_ADMIN_OFFSET + 32)?;
    Some(Pubkey::new_from_array(bytes.try_into().ok()?))
}

#[derive(Accounts)]
pub struct MigrateConfig<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub admin: Signer<'info>,

    /// CHECK: raw GlobalConfig account. The handler validates the PDA, the
    /// Anchor discriminator, the current size and the stored admin key
    /// before growing it, so it can be resized even though the old bytes no
    /// longer decode as `GlobalConfig`.
    #[account(mut, owner = crate::ID)]
    pub config: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Grow the `GlobalConfig` account for the `uncovered_bad_debt` field.
///
/// Legacy accounts are 8 bytes short of the new layout, so every typed
/// handler fails to deserialize the config until it is grown. The appended
/// bytes zero-fill — the counter starts at 0; seed it with
/// `set_uncovered_bad_debt` from a `scripts/solvency.ts` measurement if
/// legacy uncovered debt exists. Idempotent.
pub fn migrate_config(ctx: Context<MigrateConfig>) -> Result<()> {
    let target = GlobalConfig::DISCRIMINATOR.len() + GlobalConfig::INIT_SPACE;
    let info = ctx.accounts.config.to_account_info();

    let (expected_pda, _) =
        Pubkey::find_program_address(&[b"config"], &crate::ID);
    require_keys_eq!(
        info.key(),
        expected_pda,
        ErrorCode::InvalidConfigAccount
    );

    {
        let data = info.try_borrow_data()?;
        require!(
            data.len() >= GlobalConfig::DISCRIMINATOR.len()
                && data.starts_with(GlobalConfig::DISCRIMINATOR),
            ErrorCode::InvalidConfigAccount
        );
        require!(
            read_config_admin(&data) == Some(ctx.accounts.admin.key()),
            ErrorCode::Unauthorized
        );
        if data.len() > target {
            return Err(error!(ErrorCode::InvalidConfigAccount));
        }
    }

    if info.data_len() < target {
        let rent = Rent::get()?.minimum_balance(target);
        let current = info.lamports();
        if current < rent {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: info.clone(),
                    },
                ),
                rent - current,
            )?;
        }
        info.realloc(target, true)?;
    }

    msg!("global config migrated to {} bytes", target);
    Ok(())
}

#[derive(Accounts)]
pub struct SetUncoveredBadDebt<'info> {
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,
}

/// Set the uncovered-bad-debt counter (quote units) to an absolute value.
///
/// For seeding a freshly migrated legacy config from a `scripts/solvency.ts`
/// measurement, and for correcting drift. Day-to-day movements come from
/// `liquidate_position` (increment) and future ADL (decrement) — this setter
/// is an operator override, and it logs both values.
pub fn set_uncovered_bad_debt(
    ctx: Context<SetUncoveredBadDebt>,
    uncovered_bad_debt: u64,
) -> Result<()> {
    let config = &mut ctx.accounts.config;
    msg!(
        "uncovered bad debt: {} -> {}",
        config.uncovered_bad_debt,
        uncovered_bad_debt
    );
    config.uncovered_bad_debt = uncovered_bad_debt;
    Ok(())
}

#[derive(Accounts)]
pub struct SetTotalClaims<'info> {
    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
        has_one = admin @ ErrorCode::Unauthorized,
    )]
    pub config: Account<'info, GlobalConfig>,

    pub admin: Signer<'info>,
}

/// Set the aggregate claims counter to an absolute value (quote units).
///
/// For seeding a freshly migrated legacy config from the off-chain
/// Σ `total_collateral` (`scripts/migrate-risk-caps.ts` does this
/// automatically) and for correcting drift detected by
/// `scripts/solvency.ts`. Day-to-day movements are maintained by the
/// handlers that mutate user totals.
pub fn set_total_claims(ctx: Context<SetTotalClaims>, total_claims: u64) -> Result<()> {
    let config = &mut ctx.accounts.config;
    msg!(
        "total claims: {} -> {}",
        config.total_claims,
        total_claims
    );
    config.total_claims = total_claims;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_config_admin_uses_the_documented_offset() {
        let admin = Pubkey::new_unique();
        let mut data = vec![0u8; 144]; // legacy account size
        data[CONFIG_ADMIN_OFFSET..CONFIG_ADMIN_OFFSET + 32]
            .copy_from_slice(admin.as_ref());
        assert_eq!(read_config_admin(&data), Some(admin));
        // Truncated accounts report None instead of panicking.
        assert_eq!(read_config_admin(&data[..100]), None);
        assert_eq!(read_config_admin(&[]), None);
    }
}
