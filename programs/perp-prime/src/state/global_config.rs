use anchor_lang::prelude::*;

#[derive(InitSpace)]
#[account]
pub struct GlobalConfig{
    pub vault : Pubkey,
    pub vault_mint : Pubkey,
    pub insurance_fund : Pubkey,
    pub liquidation_fee_rate : u8,
    pub step_size: u8,
    pub admin: Pubkey,
    pub config_bump:u8,
    pub vault_bump:u8,
    pub insurance_fund_bump:u8,
    pub max_leverage:u8,
    pub pause:bool,
    pub decimals: u8,
    /// Cumulative uncovered bad debt (quote units): the portion of
    /// underwater-liquidation shortfalls the insurance fund could not absorb
    /// after keeper fees. Incremented in `liquidate_position`; the bound a
    /// future ADL increment draws down. Zero-filled by `migrate_config` on
    /// legacy accounts — seed it from `scripts/solvency.ts` if legacy
    /// uncovered debt exists.
    pub uncovered_bad_debt: u64,
    /// Σ `UserAccount.total_collateral` over all users, maintained
    /// incrementally at every total-collateral mutation site. The
    /// denominator for pro-rata withdrawals; verify with
    /// `scripts/solvency.ts` (drift check vs off-chain sum). Seeded at
    /// migration from the off-chain sum.
    pub total_claims: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `GlobalConfig` is fetched by the UI/keepers by exact account size in
    /// places; keep the layout pinned next to `migrate_config`'s target.
    #[test]
    fn global_config_account_layout_size_is_pinned() {
        assert_eq!(GlobalConfig::INIT_SPACE, 152);
        assert_eq!(GlobalConfig::DISCRIMINATOR.len() + GlobalConfig::INIT_SPACE, 160);
    }
}