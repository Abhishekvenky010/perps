use anchor_lang::prelude::*;

#[derive(AnchorSerialize,AnchorDeserialize,PartialEq,Clone,InitSpace)]
pub enum PositionStatus{
    Active = 0,
    Liquidating = 1,
}

#[account]
#[derive(InitSpace)]
pub struct UserPosition{
    pub market: Pubkey,
    pub owner:Pubkey,
    pub quantity:i64, // signed qty + = long , - = short
    pub collateral:u64,
    pub avg_entry_price:u64, // price * 1e6 - will be updated on every trade
    pub last_cumulative_funding_rate:i128,
    pub status:PositionStatus,
    pub bump:u8,
}

impl UserPosition {
    /// Settle funding accrued since the last settlement against this
    /// position's collateral and advance the funding cursor.
    ///
    /// Returns the signed delta the caller must mirror into
    /// `UserAccount.total_collateral`: negative when the trader paid (the
    /// payment is capped at the position's collateral, so the excess is
    /// forgiven bad debt rather than bricking settlement), positive when
    /// funding was received. `available_collateral` is untouched — funding
    /// moves value between position margin and total claims, never through
    /// the spendable balance directly.
    pub fn settle_funding(&mut self, cumulative_funding_rate: i128) -> i128 {
        let diff = cumulative_funding_rate.saturating_sub(self.last_cumulative_funding_rate);
        let payment = crate::risk::funding_payment(diff, self.quantity);
        self.last_cumulative_funding_rate = cumulative_funding_rate;

        if payment > 0 {
            let pay = (payment as u128).min(self.collateral as u128) as u64;
            self.collateral = self.collateral.saturating_sub(pay);
            -(pay as i128)
        } else if payment < 0 {
            let room = u64::MAX - self.collateral;
            let credited = payment.unsigned_abs().min(room as u128) as u64;
            self.collateral = self.collateral.saturating_add(credited);
            credited as i128
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn position(quantity: i64, collateral: u64, last: i128) -> UserPosition {
        UserPosition {
            market: Pubkey::default(),
            owner: Pubkey::default(),
            quantity,
            collateral,
            avg_entry_price: 0,
            last_cumulative_funding_rate: last,
            status: PositionStatus::Active,
            bump: 0,
        }
    }

    #[test]
    fn long_pays_and_short_receives_when_index_rises() {
        // Index delta 1.5e8 over 1 base token (1e6 units) == $0.15.
        let mut long = position(1_000_000, 1_000_000, 0);
        assert_eq!(long.settle_funding(150_000_000), -150_000);
        assert_eq!(long.collateral, 850_000);
        assert_eq!(long.last_cumulative_funding_rate, 150_000_000);

        let mut short = position(-1_000_000, 1_000_000, 0);
        assert_eq!(short.settle_funding(150_000_000), 150_000);
        assert_eq!(short.collateral, 1_150_000);
    }

    #[test]
    fn payment_is_capped_at_position_collateral() {
        // Owes $0.15 with only $0.10 posted: pays what exists, forgives rest,
        // and the cursor still advances so the debt cannot compound.
        let mut long = position(1_000_000, 100_000, 0);
        assert_eq!(long.settle_funding(150_000_000), -100_000);
        assert_eq!(long.collateral, 0);
        assert_eq!(long.settle_funding(150_000_000_000), 0);
    }

    #[test]
    fn falling_index_and_flat_positions() {
        let mut long = position(1_000_000, 1_000_000, 100);
        assert_eq!(long.settle_funding(0), 100 * 1_000_000 / 1_000_000_000 * -1 * -1);
        // diff -100 * qty 1e6 / 1e9 == 0 after truncation: cursor moves, no dust.
        assert_eq!(long.last_cumulative_funding_rate, 0);

        let mut flat = position(0, 0, 0);
        assert_eq!(flat.settle_funding(150_000_000), 0);
        assert_eq!(flat.last_cumulative_funding_rate, 150_000_000);
    }
}