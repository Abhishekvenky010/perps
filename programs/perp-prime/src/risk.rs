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

use crate::{error::ErrorCode, FUNDING_RATE_SCALE, MAX_FUNDING_RATE_SCALED, PRICE_SCALE};

/// Basis-point denominator (100% == 10_000 bps).
pub const BPS_DENOMINATOR: u64 = 10_000;

/// Absolute notional value of a position, in quote units.
pub fn notional(quantity: i64, price: u64) -> Result<i128> {
    let qty = (quantity as i128).checked_abs().ok_or(error!(ErrorCode::MathError))?;
    notional_i128(qty, price)
}

/// Notional for an already-absolute quantity, in quote units.
pub fn notional_i128(abs_quantity: i128, price: u64) -> Result<i128> {
    require!(abs_quantity >= 0, ErrorCode::MathError);
    abs_quantity
        .checked_mul(price as i128)
        .ok_or(error!(ErrorCode::MultiplicationError))?
        .checked_div(PRICE_SCALE)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))
}

/// True when a signed quantity's notional at `mark` exceeds `cap`
/// (quote units). A zero cap means unlimited (migrated legacy accounts only).
pub fn exceeds_position_cap(quantity_after: i64, mark: u64, cap: u64) -> Result<bool> {
    if cap == 0 {
        return Ok(false);
    }
    Ok(notional(quantity_after, mark)? > cap as i128)
}

/// True when adding `oi_delta` to the market's current open interest would
/// push its mark-valued notional past `cap` (quote units). Reducing orders
/// and zero (unlimited) caps never exceed.
pub fn exceeds_oi_cap(
    current_open_interest: u128,
    oi_delta: i128,
    mark: u64,
    cap: u64,
) -> Result<bool> {
    if cap == 0 || oi_delta <= 0 {
        return Ok(false);
    }
    let current = i128::try_from(current_open_interest)
        .map_err(|_| error!(ErrorCode::MathError))?;
    let projected = current
        .checked_add(oi_delta)
        .ok_or(error!(ErrorCode::AdditionOverflow))?;
    Ok(notional_i128(projected, mark)? > cap as i128)
}

/// Funding rate (fraction of notional per interval, scaled by
/// `FUNDING_RATE_SCALE`) implied by the perp trading away from the oracle
/// mark: longs pay when the perp trades above the mark. Bounded by the
/// market's stored clamp and, for legacy accounts whose clamp predates this
/// convention, by the protocol hard ceiling. Zero before the first trade.
pub fn funding_rate_from_premium(mark: u64, perp_price: u64, clamp_scaled: i64) -> i64 {
    if mark == 0 || perp_price == 0 {
        return 0;
    }
    let premium_scaled = (mark as i128 - perp_price as i128)
        .checked_mul(FUNDING_RATE_SCALE)
        .map(|n| n / mark as i128)
        .unwrap_or(0);
    let clamp = (clamp_scaled as i128)
        .abs()
        .min(MAX_FUNDING_RATE_SCALED as i128);
    premium_scaled.clamp(-clamp, clamp) as i64
}

/// Per-second increment of the cumulative funding index implied by an
/// interval funding rate.
///
/// The index is denominated so that `delta * quantity / FUNDING_SCALE`
/// equals `rate * notional` over one interval: with both scales at 1e9 the
/// per-interval index delta is simply `rate_fraction * mark`.
pub fn funding_velocity(rate_scaled: i64, mark: u64, interval_hours: u8) -> i128 {
    if rate_scaled == 0 || mark == 0 || interval_hours == 0 {
        return 0;
    }
    let per_interval =
        (mark as i128) * (rate_scaled as i128) / FUNDING_RATE_SCALE;
    per_interval / (interval_hours as i128 * 3_600)
}

/// Funding payment for one settlement, in quote units. Positive means the
/// position pays (longs when the index rose, shorts when it fell); negative
/// means it receives.
pub fn funding_payment(index_diff: i128, quantity: i64) -> i128 {
    index_diff
        .checked_mul(quantity as i128)
        .unwrap_or(if (index_diff > 0) == (quantity > 0) {
            i128::MAX
        } else {
            i128::MIN
        })
        / crate::FUNDING_SCALE
}

/// True when moving from `before` to `after` strictly shrinks the position
/// without crossing zero. Used to let de-risking orders through when a market
/// is close-only.
pub fn is_reducing(before: i64, after: i64) -> bool {
    if before > 0 {
        after >= 0 && after < before
    } else if before < 0 {
        after <= 0 && after > before
    } else {
        false
    }
}

/// Change in one-sided (long) open interest implied by moving a position from
/// `old_qty` to `new_qty`.
///
/// Open interest is the sum of long exposure, so a fill's market-wide delta is
/// the sum of this function applied to each participant. `long_delta` is also
/// a convenient *upper bound* on the delta caused by a single order: no
/// position change can add more long exposure than the order size.
pub fn long_delta(old_qty: i64, new_qty: i64) -> i128 {
    (new_qty.max(0) as i128) - (old_qty.max(0) as i128)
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

/// How much of a liquidation shortfall (amount owed beyond a position's
/// margin) the insurance fund can absorb from its post-fee balance.
/// Keeper fees are senior: callers deduct them before calling this.
pub fn insurance_cover(shortfall: i128, insurance_balance: u64) -> u64 {
    if shortfall <= 0 {
        return 0;
    }
    (shortfall as u128).min(insurance_balance as u128) as u64
}

/// ADL haircut for one winning position: at most its unrealized profit
/// (principal collateral is never touched), at most its posted collateral,
/// and at most the remaining uncovered-bad-debt counter. Zero for
/// non-profitable positions or an exhausted counter — the last bound is what
/// makes permissionless ADL safe to crank.
pub fn adl_haircut(profit: i128, collateral: u64, uncovered_remaining: u64) -> u64 {
    if profit <= 0 || uncovered_remaining == 0 {
        return 0;
    }
    (profit as u128)
        .min(collateral as u128)
        .min(uncovered_remaining as u128) as u64
}

/// Adjust a claims counter by a signed delta, saturating at both ends.
/// Used for `GlobalConfig.total_claims` (Σ user `total_collateral`): handler
/// paths compute the *actual* applied delta (after any saturating clamps on
/// the user account) and fold it in here, so counter maintenance can never
/// brick a fill/close/liquidation.
pub fn apply_claims_delta(current: u64, delta: i128) -> u64 {
    if delta >= 0 {
        current.saturating_add(delta.min(u64::MAX as i128) as u64)
    } else {
        current.saturating_sub(delta.unsigned_abs().min(u64::MAX as u128) as u64)
    }
}

/// Pro-rata withdrawal payout (quote units).
///
/// Solvent in aggregate (`total_claims <= vault`): pay the request in full
/// (still capped at the vault balance as a drift guard). Insolvent: pay the
/// coverage fraction `vault / total_claims` of the request, floored. The
/// fraction is invariant under withdrawal splitting, so taking many small
/// withdrawals cannot extract more than one large one.
pub fn prorata_payout(requested: u64, vault_balance: u64, total_claims: u64) -> u64 {
    if requested == 0 || vault_balance == 0 {
        return 0;
    }
    if total_claims <= vault_balance {
        return requested.min(vault_balance);
    }
    let payout = (requested as u128 * vault_balance as u128) / total_claims as u128;
    payout
        .min(requested as u128)
        .min(vault_balance as u128) as u64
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

    #[test]
    fn reducing_orders_only_shrink_without_crossing_zero() {
        assert!(is_reducing(10, 4));
        assert!(is_reducing(10, 0));
        assert!(is_reducing(-10, -4));
        assert!(is_reducing(-10, 0));

        // Flat is never reducing, and a flip is an opening order.
        assert!(!is_reducing(0, 5));
        assert!(!is_reducing(0, -5));
        assert!(!is_reducing(10, -1));
        assert!(!is_reducing(-10, 1));
        assert!(!is_reducing(10, 10));
    }

    #[test]
    fn long_delta_counts_only_positive_exposure() {
        // Flat -> long adds, flat -> short does not.
        assert_eq!(long_delta(0, 10), 10);
        assert_eq!(long_delta(0, -10), 0);
        // Long -> short removes all long exposure (flip through zero).
        assert_eq!(long_delta(10, -5), -10);
        // Short -> long adds the whole new long leg.
        assert_eq!(long_delta(-5, 10), 10);
    }

    #[test]
    fn notional_i128_matches_the_signed_helper() {
        assert_eq!(
            notional_i128(1_000_000, 150_000_000_000).unwrap(),
            notional(1_000_000, 150_000_000_000).unwrap()
        );
    }

    #[test]
    fn position_cap_boundary_is_inclusive() {
        let mark = 150_000_000_000u64; // $150
        let cap = 150_000_000u64; // $150 of notional
        // Exactly at the cap passes, one base unit over fails. Shorts are
        // charged on absolute notional too.
        assert!(!exceeds_position_cap(1_000_000, mark, cap).unwrap());
        assert!(exceeds_position_cap(1_000_001, mark, cap).unwrap());
        assert!(!exceeds_position_cap(-1_000_000, mark, cap).unwrap());
        assert!(exceeds_position_cap(-1_000_001, mark, cap).unwrap());
        // Zero quantity never exceeds; zero cap means unlimited.
        assert!(!exceeds_position_cap(0, mark, cap).unwrap());
        assert!(!exceeds_position_cap(i64::MAX, mark, 0).unwrap());
    }

    #[test]
    fn oi_cap_boundary_is_inclusive_and_reductions_pass() {
        let mark = 150_000_000_000u64; // $150
        let cap = 150_000_000u64; // $150 of OI notional
        // Projected OI exactly at the cap passes; one unit over fails.
        assert!(!exceeds_oi_cap(0, 1_000_000, mark, cap).unwrap());
        assert!(exceeds_oi_cap(0, 1_000_001, mark, cap).unwrap());
        assert!(exceeds_oi_cap(500_000, 500_001, mark, cap).unwrap());
        // Reducing orders always pass, even when OI is already over the cap
        // (e.g. after the mark moved against existing positions).
        assert!(!exceeds_oi_cap(2_000_000, -1_000_000, mark, cap).unwrap());
        assert!(!exceeds_oi_cap(2_000_000, 0, mark, cap).unwrap());
        // Zero cap means unlimited.
        assert!(!exceeds_oi_cap(0, i128::MAX / 2, mark, 0).unwrap());
    }

    #[test]
    fn funding_rate_follows_premium_and_clamps() {
        let scale = 1_000_000_000u64;
        let mark = 150 * scale;
        // Perp 1% below the mark: longs pay 1% per interval, bounded by clamp.
        assert_eq!(funding_rate_from_premium(mark, 148_500_000_000, 10_000), 10_000);
        assert_eq!(funding_rate_from_premium(mark, 148_500_000_000, 5_000), 5_000);
        // Perp above the mark flips the sign: shorts pay.
        assert_eq!(funding_rate_from_premium(mark, 151_500_000_000, 10_000), -10_000);
        // Small premium passes through unclamped (0.1%).
        assert_eq!(funding_rate_from_premium(mark, 149_850_000_000, 10_000), 1_000);
        // Legacy clamp (1e9 in old price units) is hard-bounded, not trusted.
        assert_eq!(
            funding_rate_from_premium(mark, 75_000_000_000, 1_000_000_000),
            MAX_FUNDING_RATE_SCALED
        );
        // No reference yet: no rate.
        assert_eq!(funding_rate_from_premium(0, 100, 10_000), 0);
        assert_eq!(funding_rate_from_premium(mark, 0, 10_000), 0);
        assert_eq!(funding_rate_from_premium(mark, 148_500_000_000, 0), 0);
    }

    #[test]
    fn funding_velocity_recovers_rate_times_notional_per_interval() {
        let mark = 150_000_000_000u64; // $150
        // 0.1% per hour on $150 notional == $0.15 per base token per hour.
        let velocity = funding_velocity(1_000, mark, 1);
        assert_eq!(velocity, 150_000_000 / 3_600);
        let payment_per_hour = funding_payment(velocity * 3_600, 1_000_000);
        assert_eq!(payment_per_hour, 149_997); // $0.149997 (truncation dust)
        // Shorts receive the same amount; a falling index flips both signs.
        assert_eq!(funding_payment(velocity * 3_600, -1_000_000), -149_997);
        assert_eq!(funding_payment(-velocity * 3_600, 1_000_000), -149_997);
        // Disabled cases stay at zero.
        assert_eq!(funding_velocity(0, mark, 1), 0);
        assert_eq!(funding_velocity(1_000, 0, 1), 0);
        assert_eq!(funding_velocity(1_000, mark, 0), 0);
    }

    #[test]
    fn insurance_cover_is_bounded_by_shortfall_and_balance() {
        // No shortfall, no cover — even with a full fund.
        assert_eq!(insurance_cover(0, 1_000_000), 0);
        assert_eq!(insurance_cover(-500, 1_000_000), 0);
        // Partial cover when the fund is thinner than the shortfall.
        assert_eq!(insurance_cover(2_000_000, 1_000_000), 1_000_000);
        // Full cover when the fund can absorb the whole shortfall.
        assert_eq!(insurance_cover(500_000, 1_000_000), 500_000);
        // Empty fund covers nothing (bad debt stays uncovered).
        assert_eq!(insurance_cover(500_000, 0), 0);
    }

    #[test]
    fn adl_haircut_respects_profit_collateral_and_counter_bounds() {
        // Losers and flat positions are never haircut.
        assert_eq!(adl_haircut(-1, 1_000_000, 1_000_000), 0);
        assert_eq!(adl_haircut(0, 1_000_000, 1_000_000), 0);
        // Exhausted counter: nobody is haircut (the anti-griefing bound).
        assert_eq!(adl_haircut(500_000, 1_000_000, 0), 0);
        // Capped by profit: principal collateral is untouchable.
        assert_eq!(adl_haircut(200_000, 1_000_000, 1_000_000), 200_000);
        // Capped by collateral when profit exceeds posted margin.
        assert_eq!(adl_haircut(2_000_000, 1_000_000, 1_000_000), 1_000_000);
        // Capped by the remaining counter.
        assert_eq!(adl_haircut(500_000, 1_000_000, 150_000), 150_000);
    }

    #[test]
    fn adl_sequence_never_exceeds_the_counter() {
        // Winners with profits [300k, 200k, 100k] against 400k of recorded
        // bad debt: total haircut is exactly the counter, last winner keeps
        // the excess profit.
        let mut remaining = 400_000u64;
        let mut total = 0u64;
        for profit in [300_000_i128, 200_000, 100_000] {
            let cut = adl_haircut(profit, 1_000_000, remaining);
            total += cut;
            remaining -= cut;
        }
        assert_eq!(total, 400_000);
        assert_eq!(remaining, 0);
    }

    #[test]
    fn claims_delta_saturates_at_both_ends() {
        assert_eq!(apply_claims_delta(100, 50), 150);
        assert_eq!(apply_claims_delta(100, -30), 70);
        assert_eq!(apply_claims_delta(100, 0), 100);
        // Saturating: never wraps, never bricks the caller.
        assert_eq!(apply_claims_delta(u64::MAX, 1), u64::MAX);
        assert_eq!(apply_claims_delta(0, -1), 0);
        assert_eq!(apply_claims_delta(100, i128::MIN), 0);
        assert_eq!(apply_claims_delta(100, i128::MAX), u64::MAX);
    }

    #[test]
    fn prorata_payout_full_when_solvent_fraction_when_not() {
        // Solvent: full payout, capped at the vault as a drift guard.
        assert_eq!(prorata_payout(100, 1_000, 500), 100);
        assert_eq!(prorata_payout(100, 40, 30), 40);
        // Insolvent at 50% coverage: half of every request.
        assert_eq!(prorata_payout(100, 500, 1_000), 50);
        // Withdrawing the entire claims gets the entire vault, pro-rata.
        assert_eq!(prorata_payout(1_000, 500, 1_000), 500);
        // Floored division; sub-unit payouts round to zero (caller rejects).
        // Payout is also capped at the vault balance itself.
        assert_eq!(prorata_payout(100, 100, 300), 33);
        assert_eq!(prorata_payout(100, 1, 3), 1);
        assert_eq!(prorata_payout(2, 1, 3), 0);
        assert_eq!(prorata_payout(1, 1, 3), 0);
        // Degenerate inputs.
        assert_eq!(prorata_payout(0, 1_000, 500), 0);
        assert_eq!(prorata_payout(100, 0, 500), 0);
        assert_eq!(prorata_payout(100, 500, 0), 100);
    }

    #[test]
    fn prorata_fraction_is_invariant_under_splitting() {
        // $100 claim against 500 vault / 1000 claims pays 50; afterwards the
        // vault/claims ratio is unchanged, so the next $100 also pays 50.
        let vault = 500u64;
        let claims = 1_000u64;
        let first = prorata_payout(100, vault, claims);
        let second = prorata_payout(100, vault - first, claims - 100);
        assert_eq!(first, 50);
        assert_eq!(second, 50);
    }
}
