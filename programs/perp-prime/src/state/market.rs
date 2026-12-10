use anchor_lang::prelude::*;

/// Lifecycle of a listing.
///
/// `CloseOnly` stops *new* orders from being accepted while leaving the
/// existing book, settlements and position closes untouched. Admins pair it
/// with the global `pause` when they need to halt matching entirely.
#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[repr(u8)]
pub enum MarketStatus {
    #[default]
    Active = 0,
    CloseOnly = 1,
}

// TODO: WHY are not storing the last oracle_price ?
#[account]
#[derive(InitSpace)]
pub struct Market{
    pub bids: Pubkey,
    pub asks:Pubkey,
    pub request_queue: Pubkey,
    pub event_queue: Pubkey,
    #[max_len(15)]
    pub pair: String,
    pub oracle_price_feed: Pubkey,
    // Funding State
    pub funding_rate : i64, // current per-interval rate, fraction scaled 1e6
    pub funding_clamp:i64, // max |rate| per interval, fraction scaled 1e6
    pub last_funding_time:i128,
    pub funding_interval:u8, // hours
    pub cummulative_funding_rate : i128,
    pub current_funding_velocity: i128,
    pub open_interest: u128, 
    pub initial_margin_rate: u64,
    pub maintainence_margin: u64,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub base_lot_size: u64,
    pub quote_lot_size: u64,
    pub sequence: u64,
    pub last_price: u64,
    /// Last Pyth mark price seen by the program, normalised to PRICE_SCALE.
    pub last_oracle_price: u64,
    pub last_traded_ts: i64,
    pub market_bump : u8,
    pub bids_bump: u8,
    pub asks_bump: u8,
    pub event_queue_bump: u8,
    pub request_queue_bump: u8,
    /// Pre-market sandbox: maximum leverage scaled by 10_000.
    /// 20_000 == 2x, 100_000 == 10x. Enforced at order placement.
    pub max_leverage_bps: u64,
    /// Pre-market sandbox: reject new exposure when the mark moves more than
    /// this many bps in a single observation. 0 disables the breaker.
    pub circuit_breaker_bps: u64,
    /// Maximum total open interest, in quote units (USDC, 6 decimals).
    /// 0 means "unlimited" and is only used by accounts migrated from the
    /// pre-cap layout; new listings must set a positive cap.
    pub max_open_interest: u64,
    /// Maximum absolute notional a single trader may hold in this market,
    /// in quote units (USDC, 6 decimals). 0 means unlimited.
    pub max_position_notional: u64,
    /// Listing lifecycle. New listings start `Active`.
    pub status: MarketStatus,
}

/// Clamp a signed OI delta. Returns the new value and whether it was clamped.
pub(crate) fn next_open_interest(current: u128, delta: i128) -> (u128, bool) {
    let current = i128::try_from(current).unwrap_or(i128::MAX);
    let next = current.saturating_add(delta);
    (next.max(0) as u128, next < 0)
}

impl Market {
    /// Advance the cumulative funding index to `current_ts` at the current
    /// velocity. Called before any settlement so accrued funding cannot be
    /// dodged by closing (or being liquidated) between crank updates.
    pub fn advance_funding_index(&mut self, current_ts: i128) -> Result<()> {
        if self.last_funding_time == 0 {
            self.last_funding_time = current_ts;
            return Ok(());
        }
        let elapsed = current_ts
            .checked_sub(self.last_funding_time)
            .unwrap_or(0)
            .max(0);
        if elapsed > 0 {
            let funding_added = self
                .current_funding_velocity
                .checked_mul(elapsed)
                .ok_or(error!(crate::error::ErrorCode::MultiplicationError))?;
            self.cummulative_funding_rate = self
                .cummulative_funding_rate
                .checked_add(funding_added)
                .ok_or(error!(crate::error::ErrorCode::AdditionOverflow))?;
            self.last_funding_time = current_ts;
        }
        Ok(())
    }

    pub fn is_active(&self) -> bool {
        self.status == MarketStatus::Active
    }

    /// Apply a signed open-interest delta.
    ///
    /// Deliberately saturating: `open_interest` was not maintained before the
    /// cap upgrade, so migrated markets start at zero while real positions may
    /// still exist. A de-risking fill/close must never brick on that legacy
    /// drift, and clamping at zero only makes the cap more conservative.
    pub fn apply_open_interest(&mut self, delta: i128) {
        let (next, clamped) = next_open_interest(self.open_interest, delta);
        if clamped {
            msg!(
                "open_interest clamped to 0 (delta {}, current {})",
                delta,
                self.open_interest
            );
        }
        self.open_interest = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_interest_delta_saturates_at_zero() {
        assert_eq!(next_open_interest(0, 10), (10, false));
        assert_eq!(next_open_interest(10, -4), (6, false));
        // Legacy markets start at 0 with real positions; a close must clamp,
        // not underflow.
        assert_eq!(next_open_interest(0, -10), (0, true));
        assert_eq!(next_open_interest(3, -10), (0, true));
    }

    /// The frontend and keeper discover markets by exact account size, so any
    /// layout change must bump this test and those constants together.
    #[test]
    fn market_account_layout_size_is_pinned() {
        assert_eq!(Market::INIT_SPACE, 426);
        assert_eq!(Market::DISCRIMINATOR.len() + Market::INIT_SPACE, 434);
    }
}