//! Pyth price reader.
//!
//! PerpPrime consumes the Pyth **pull oracle**. A `PriceUpdateV2` account is
//! passed into every instruction that needs a mark price (order placement,
//! funding accrual, liquidation). The account is validated here for:
//!
//! 1. correct feed id (the market stores the 32-byte feed id),
//! 2. staleness (`MAX_PRICE_AGE`),
//! 3. sanity (positive price, confidence band not wider than 1%).
//!
//! The raw Pyth value is then normalised to the program-wide `PRICE_SCALE`
//! (1e9) so the risk engine can treat every price identically regardless of
//! the feed's native exponent.

use anchor_lang::prelude::*;
use anchor_lang::AccountDeserialize;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use crate::{error::ErrorCode, PRICE_SCALE};

/// Pyth's pull-oracle receiver. Writes short-lived `PriceUpdateV2` accounts.
pub const PYTH_RECEIVER_PROGRAM: Pubkey =
    pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// Pyth's push-oracle program. Owns the long-lived, per-feed accounts that the
/// receiver can keep refreshing (`update_price_feed`). Those accounts use the
/// same `PriceUpdateV2` layout, so consumers can read either kind.
pub const PYTH_PUSH_ORACLE_PROGRAM: Pubkey =
    pubkey!("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");

/// Reject updates older than this many seconds.
pub const MAX_PRICE_AGE: u64 = 60;

/// Maximum tolerated confidence band, in basis points of the price (100 == 1%).
pub const MAX_CONFIDENCE_BPS: i128 = 100;

/// Read the mark price for `feed_id`, normalised to `PRICE_SCALE`.
///
/// Accepts accounts owned by either Pyth program so the same market works with
/// ephemeral post-update accounts and with a continuously refreshed price feed.
pub fn read_price(price_update: &AccountInfo, feed_id: [u8; 32]) -> Result<u64> {
    require!(
        price_update.owner == &PYTH_RECEIVER_PROGRAM
            || price_update.owner == &PYTH_PUSH_ORACLE_PROGRAM,
        ErrorCode::InvalidOracle
    );

    let clock = Clock::get()?;

    let data = price_update.try_borrow_data()?;
    let update = PriceUpdateV2::try_deserialize(&mut data.as_ref())?;

    // Full verification + staleness check.
    let price = update.get_price_no_older_than(&clock, MAX_PRICE_AGE, &feed_id)?;

    require!(price.price > 0, ErrorCode::InvalidPrice);

    // Reject quotes whose confidence band is wider than MAX_CONFIDENCE_BPS.
    let scaled_conf = (price.conf as i128)
        .checked_mul(10_000)
        .ok_or(error!(ErrorCode::MultiplicationError))?;
    let allowed = (price.price as i128)
        .checked_mul(MAX_CONFIDENCE_BPS)
        .ok_or(error!(ErrorCode::MultiplicationError))?;
    require!(scaled_conf <= allowed, ErrorCode::PriceTooUncertain);

    normalize(price.price, price.exponent)
}

/// Convert `mantissa * 10^exponent` into a `u64` scaled by `PRICE_SCALE`.
pub fn normalize(mantissa: i64, exponent: i32) -> Result<u64> {
    require!(mantissa > 0, ErrorCode::InvalidPrice);

    let value: i128 = if exponent >= 0 {
        let factor = checked_pow10(exponent as u32)?;
        (mantissa as i128)
            .checked_mul(factor)
            .ok_or(error!(ErrorCode::MultiplicationError))?
            .checked_mul(PRICE_SCALE)
            .ok_or(error!(ErrorCode::MultiplicationError))?
    } else {
        let divisor = checked_pow10((-exponent) as u32)?;
        (mantissa as i128)
            .checked_mul(PRICE_SCALE)
            .ok_or(error!(ErrorCode::MultiplicationError))?
            .checked_div(divisor)
            .ok_or(error!(ErrorCode::DivisonUnderFlow))?
    };

    require!(value > 0, ErrorCode::InvalidPrice);
    u64::try_from(value).map_err(|_| ErrorCode::MathError.into())
}

fn checked_pow10(exp: u32) -> Result<i128> {
    let mut acc: i128 = 1;
    for _ in 0..exp {
        acc = acc.checked_mul(10).ok_or(error!(ErrorCode::MultiplicationError))?;
    }
    Ok(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_negative_exponent() {
        // SOL/USD ~ $150 with exponent -8 => 150_00000000 * 10^-8
        assert_eq!(normalize(15_000_000_000, -8).unwrap(), 150_000_000_000);
        // BTC/USD $100k with exponent -8
        assert_eq!(normalize(10_000_000_000_000, -8).unwrap(), 100_000_000_000_000);
    }

    #[test]
    fn rejects_zero() {
        assert!(normalize(0, -8).is_err());
    }
}
