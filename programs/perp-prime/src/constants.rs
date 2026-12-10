use anchor_lang::prelude::*;

#[constant]
pub const SEED: &str = "anchor";

#[constant]
pub const PROGRAM_ID: &str = "9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T";

#[constant]
pub const PRICE_SCALE:i128 = 1_000_000_000; // for oracles

#[constant]
pub const FUNDING_SCALE:i128 = 1_000_000_000;

#[constant]
pub const MARGIN_SCALE:u8 = 100;

#[constant]
pub const LIQUIDATION_FEE_BPS: u64 = 50;

/// Hard ceiling for a market's total open interest, in quote units (USDC,
/// 6 decimals). This bounds the damage a single permissionless listing can do
/// to the shared vault; the real bank-run defence still needs global claim
/// accounting and ADL.
pub const MAX_OPEN_INTEREST_NOTIONAL: u64 = 10_000_000_000_000; // $10,000,000

/// Hard ceiling for one trader's position in a market, quote units.
pub const MAX_POSITION_NOTIONAL: u64 = 1_000_000_000_000; // $1,000,000

/// Tighter ceilings for order-book priced listings (no external oracle).
pub const BOOK_MAX_OPEN_INTEREST_NOTIONAL: u64 = 250_000_000_000; // $250,000

pub const BOOK_MAX_POSITION_NOTIONAL: u64 = 25_000_000_000; // $25,000

/// Conservative caps applied by `migrate_market` so a freshly grown account is
/// never left temporarily uncapped. Admins can tune them afterwards.
pub const DEFAULT_MAX_OPEN_INTEREST_NOTIONAL: u64 = 1_000_000_000_000; // $1,000,000

pub const DEFAULT_MAX_POSITION_NOTIONAL: u64 = 100_000_000_000; // $100,000

/// Funding rates and clamps are fractions of notional scaled by this
/// (10_000 == 0.01% per funding interval).
pub const FUNDING_RATE_SCALE: i128 = 1_000_000;

/// Hard ceiling for a single interval's funding rate, whatever clamp a
/// market stores. Legacy markets carry a pre-funding clamp of 1e9 (old
/// price-unit semantics); clamping here keeps them safe until an admin runs
/// `set_funding_config`.
pub const MAX_FUNDING_RATE_SCALED: i64 = 25_000; // 2.5% per interval

/// `Market.funding_interval` is measured in hours.
pub const FUNDING_INTERVAL_HOURS: u8 = 1;

