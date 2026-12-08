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
