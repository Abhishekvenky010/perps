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

declare_id!("9ANPbgLTux8LZrwMSVgxiXMc4wvWH5mmzHdbdxR7E6ik");

#[program]
pub mod perp_prime {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, step_size: u8, fee_rate: u8, decimals: u8) -> Result<()> {
        handlers::initialize(ctx, step_size, fee_rate, decimals)?;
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
