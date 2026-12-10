pub mod constants;
pub mod error;
pub mod handlers;
pub mod oracle;
pub mod risk;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use handlers::*;
pub use state::*;

declare_id!("9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T");

#[program]
pub mod perp_prime {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, step_size: u8, fee_rate: u8, decimals: u8) -> Result<()> {
        handlers::initialize(ctx, step_size, fee_rate, decimals)?;
        Ok(())
    }

    pub fn set_pause(ctx: Context<SetPause>, paused: bool) -> Result<()> {
        handlers::set_pause(ctx, paused)
    }

    pub fn transfer_admin(ctx: Context<TransferAdmin>) -> Result<()> {
        handlers::transfer_admin(ctx)
    }

    pub fn set_liquidation_fee(ctx: Context<SetLiquidationFee>, fee_bps: u8) -> Result<()> {
        handlers::set_liquidation_fee(ctx, fee_bps)
    }

    /// Grow a Market account created before the risk-cap fields existed.
    /// Idempotent; the new bytes are zeroed (Active status, unlimited caps)
    /// and the admin can tune them with `set_market_caps`.
    pub fn migrate_market(ctx: Context<MigrateMarket>) -> Result<()> {
        handlers::migrate_market(ctx)
    }

    pub fn set_market_caps(
        ctx: Context<SetMarketCaps>,
        max_open_interest: u64,
        max_position_notional: u64,
    ) -> Result<()> {
        handlers::set_market_caps(ctx, max_open_interest, max_position_notional)
    }

    pub fn set_market_status(ctx: Context<SetMarketStatus>, status: MarketStatus) -> Result<()> {
        handlers::set_market_status(ctx, status)
    }

    /// Set a market's funding clamp (1e6-scaled fraction per interval, 0
    /// disables) and funding interval in hours.
    pub fn set_funding_config(
        ctx: Context<SetFundingConfig>,
        funding_clamp: i64,
        funding_interval_hours: u8,
    ) -> Result<()> {
        handlers::set_funding_config(ctx, funding_clamp, funding_interval_hours)
    }

    /// Grow a legacy `GlobalConfig` account for the `uncovered_bad_debt`
    /// field. Idempotent; the counter starts at 0.
    pub fn migrate_config(ctx: Context<MigrateConfig>) -> Result<()> {
        handlers::migrate_config(ctx)
    }

    /// Set the uncovered-bad-debt counter to an absolute value (quote units).
    pub fn set_uncovered_bad_debt(
        ctx: Context<SetUncoveredBadDebt>,
        uncovered_bad_debt: u64,
    ) -> Result<()> {
        handlers::set_uncovered_bad_debt(ctx, uncovered_bad_debt)
    }

    /// Set the aggregate total-claims counter to an absolute value (quote
    /// units). For seeding after migration / correcting measured drift.
    pub fn set_total_claims(ctx: Context<SetTotalClaims>, total_claims: u64) -> Result<()> {
        handlers::set_total_claims(ctx, total_claims)
    }

    /// ADL: haircut winning positions supplied as remaining accounts
    /// (position + user account pairs) to absorb recorded uncovered bad
    /// debt, bounded per-position by unrealized profit at the stored mark.
    pub fn apply_adl<'info>(ctx: Context<'_, '_, 'info, 'info, ApplyAdl<'info>>) -> Result<()> {
        handlers::apply_adl(ctx)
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
        handlers::initialize_market(
            ctx,
            pair,
            oracle_price_feed,
            funding_rate,
            funding_clamp,
            initial_margin_rate,
            maintainence_margin,
            base_mint,
            quote_mint,
            base_lot_size,
            quote_lot_size,
            max_leverage_bps,
            circuit_breaker_bps,
            max_open_interest,
            max_position_notional,
        )?;
        Ok(())
    }

    pub fn initialize_user_position(ctx: Context<InitializeUserPosition>) -> Result<()> {
        handlers::initialize_user_position(ctx)?;
        Ok(())
    }

    pub fn deposit_collateral(ctx: Context<DepositCollateral>, amount: u64) -> Result<()> {
        handlers::deposit_collateral(ctx, amount)?;
        Ok(())
    }

    pub fn place_perp_order(
        ctx: Context<PlacePerpOrder>,
        pair: String,
        limit_price: u64,
        quantity: u64,
        side: OrderSide,
        position: OrderPosition,
        margin: u64,
        order_type: OrderType,
        client_order_id: u64,
    ) -> Result<()> {
        handlers::place_perp_order(
            ctx,
            pair,
            limit_price,
            quantity,
            side,
            position,
            margin,
            order_type,
            client_order_id,
        )?;
        Ok(())
    }

    pub fn create_open_orders_account(ctx: Context<CreateOpenOrdersAccount>) -> Result<()> {
        handlers::create_open_orders_account(ctx)?;
        Ok(())
    }

    pub fn cancel_order(ctx: Context<CancelOrder>, client_order_id: u64) -> Result<()> {
        handlers::cancel_order(ctx, client_order_id)?;
        Ok(())
    }

    pub fn process_request(ctx: Context<ProcessRequest>, pair: String) -> Result<()> {
        handlers::process_request(ctx, pair)?;
        Ok(())
    }

    pub fn consume_events<'info>(
        ctx: Context<'_, '_, 'info, 'info, ConsumeEvents<'info>>,
        max_events: u64,
    ) -> Result<()> {
        handlers::consume_event(ctx, max_events)?;
        Ok(())
    }

    pub fn liquidate_position(ctx: Context<LiquidatePosition>) -> Result<()> {
        handlers::liquidate_position(ctx)?;
        Ok(())
    }

    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        handlers::close_position(ctx)?;
        Ok(())
    }

    pub fn withdraw_collateral(ctx: Context<WithdrawCollateral>, amount_to_withdraw: u64) -> Result<()> {
        handlers::withdraw_collateral(ctx, amount_to_withdraw)?;
        Ok(())
    }
}
