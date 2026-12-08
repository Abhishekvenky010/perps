//! Risk engine math.
//!
//! Unit system (single, consistent convention used across the program):
//!
//! * `quantity`  : signed base units, 6 decimals (1_000_000 == 1 base token)
//! * `price`     : quote (USD) per base, scaled by `PRICE_SCALE` (1e9)
//! * `collateral`: quote units, 6 decimals (1_000_000 == 1 USDC)
//!
//! With those units `quantity * price / PRICE_SCALE` lands in quote units, so
//! notional, PnL, margin requirements and fees all share one denomination.
//!
//! Everything is computed in `i128` to avoid the silent u64 overflows the
//! original handlers were exposed to.

use anchor_lang::prelude::*;

use crate::{error::ErrorCode, PRICE_SCALE};

/// Basis-point denominator (100% == 10_000 bps).
pub const BPS_DENOMINATOR: u64 = 10_000;

/// Absolute notional value of a position, in quote units.
pub fn notional(quantity: i64, price: u64) -> Result<i128> {
    let qty = (quantity as i128).checked_abs().ok_or(error!(ErrorCode::MathError))?;
    qty.checked_mul(price as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(PRICE_SCALE)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// Unrealised PnL for a position marked at `mark_price`.
///
/// Long (`quantity > 0`) profits when mark > entry; short profits when
/// mark < entry. Result is in quote units (can be negative).
pub fn unrealized_pnl(quantity: i64, entry_price: u64, mark_price: u64) -> Result<i128> {
    (mark_price as i128)
        .checked_sub(entry_price as i128)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?
        .checked_mul(quantity as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(PRICE_SCALE)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// Account equity = posted margin for the position + unrealised PnL.
pub fn equity(collateral: u64, pnl: i128) -> Result<i128> {
    (collateral as i128)
        .checked_add(pnl)
        .ok_or(error!(ErrorCode::AdditionOverflow))
}

/// Maintenance-margin requirement in quote units.
pub fn maintenance_requirement(notional: i128, maintenance_bps: u64) -> Result<i128> {
    notional
        .checked_mul(maintenance_bps as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(BPS_DENOMINATOR as i128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// Initial-margin requirement in quote units (what must be posted to open).
pub fn initial_requirement(notional: i128, initial_bps: u64) -> Result<i128> {
    notional
        .checked_mul(initial_bps as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(BPS_DENOMINATOR as i128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// Absolute move between two marks, in basis points of the reference.
/// Returns 0 when there is no reference yet (first observation).
pub fn deviation_bps(reference: u64, mark: u64) -> u64 {
    if reference == 0 {
        return 0;
    }
    let diff = reference.abs_diff(mark) as u128;
    ((diff * BPS_DENOMINATOR as u128) / reference as u128) as u64
}

/// Sandbox circuit breaker: true when the next mark is too far from the last
/// accepted observation. `limit_bps == 0` disables the breaker.
pub fn circuit_breaker_tripped(reference: u64, mark: u64, limit_bps: u64) -> bool {
    limit_bps > 0 && deviation_bps(reference, mark) > limit_bps
}

/// Liquidation penalty in quote units, paid from the trader to the insurance fund.
pub fn liquidation_fee(notional: i128, fee_bps: u64) -> Result<i128> {
    notional
        .checked_mul(fee_bps as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(BPS_DENOMINATOR as i128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// True when a position has slipped below its maintenance margin.
pub fn is_liquidatable(
    collateral: u64,
    quantity: i64,
    entry_price: u64,
    mark_price: u64,
    maintenance_bps: u64,
) -> Result<bool> {
    if quantity == 0 {
        return Ok(false);
    }
    let notional = notional(quantity, mark_price)?;
    let pnl = unrealized_pnl(quantity, entry_price, mark_price)?;
    let equity = equity(collateral, pnl)?;
    let requirement = maintenance_requirement(notional, maintenance_bps)?;
    Ok(equity < requirement)
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: i128 = PRICE_SCALE;

    #[test]
    fn notional_and_pnl_are_denominated_in_quote_units() {
        // 1 base (1e6 units) at $150 (150e9) == 150e6 quote units ($150)
        assert_eq!(notional(1_000_000, 150_000_000_000).unwrap(), 150_000_000);

        // +10% move on 1 base long == +$15
        let pnl = unrealized_pnl(1_000_000, 150_000_000_000, 165_000_000_000).unwrap();
        assert_eq!(pnl, 15_000_000);

        // short profits on the way down
        let pnl = unrealized_pnl(-1_000_000, 150_000_000_000, 135_000_000_000).unwrap();
        assert_eq!(pnl, 15_000_000);
    }

    #[test]
    fn liquidation_triggers_below_maintenance() {
        let entry = 150_000_000_000u64; // $150
        let qty = 10_000_000i64; // 10 base
        let notional = notional(qty, entry).unwrap(); // $1500
        let maint = maintenance_requirement(notional, 500).unwrap(); // 5% == $75
        assert_eq!(maint, 75_000_000);

        // $100 margin, price flat -> equity $100 > $75 -> safe
        assert!(!is_liquidatable(100_000_000, qty, entry, entry, 500).unwrap());

        // price down to $142.40 -> pnl -$76 -> equity $24 < $75 -> liquidatable
        assert!(is_liquidatable(100_000_000, qty, entry, 142_400_000_000, 500).unwrap());
        let _ = P;
    }

    #[test]
    fn circuit_breaker_measures_step_deviation() {
        let reference = 100_000_000_000u64; // $100
        // +10% is exactly at a 1000 bps limit: allowed.
        assert_eq!(deviation_bps(reference, 110_000_000_000), 1_000);
        assert!(!circuit_breaker_tripped(
            reference,
            110_000_000_000,
            1_000
        ));
        // +10.01% trips.
        assert!(circuit_breaker_tripped(
            reference,
            110_010_000_000,
            1_000
        ));
        // Downside counts too.
        assert!(circuit_breaker_tripped(
            reference,
            89_000_000_000,
            1_000
        ));
        // First observation and disabled breakers never trip.
        assert!(!circuit_breaker_tripped(0, 42, 1_000));
        assert!(!circuit_breaker_tripped(reference, 1, 0));
    }
}
