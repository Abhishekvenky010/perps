use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked},
};

use crate::{error::ErrorCode, GlobalConfig, UserAccount};

#[derive(Accounts)]
pub struct DepositCollateral<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init_if_needed,
        payer = owner,
        space = UserAccount::DISCRIMINATOR.len() + UserAccount::INIT_SPACE,
        seeds = [b"user_account", owner.key().as_ref()],
        bump,
    )]
    pub user_account: Account<'info, UserAccount>,

    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump
    )]
    pub config: Account<'info, GlobalConfig>,

    /// The single protocol vault that custodies all trader collateral.
    #[account(
        mut,
        address = config.vault @ ErrorCode::IncorrectVault,
        constraint = vault.key() != user_ata.key() @ ErrorCode::IncorrectVault,
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub token_mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        associated_token::mint = token_mint,
        associated_token::authority = owner,
    )]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn deposit_collateral(ctx: Context<DepositCollateral>, amount: u64) -> Result<()> {
    require!(amount > 0, ErrorCode::InvalidOrderQuantity);

    let user_account = &mut ctx.accounts.user_account;

    if user_account.owner == Pubkey::default() {
        user_account.owner = ctx.accounts.owner.key();
        user_account.collateral_vault = ctx.accounts.vault.key();
        user_account.bump = ctx.bumps.user_account;
    }

    let transfer_accounts = TransferChecked {
        authority: ctx.accounts.owner.to_account_info(),
        mint: ctx.accounts.token_mint.to_account_info(),
        from: ctx.accounts.user_ata.to_account_info(),
        to: ctx.accounts.vault.to_account_info(),
    };
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            transfer_accounts,
        ),
        amount,
        ctx.accounts.token_mint.decimals,
    )?;

    user_account.total_collateral = user_account
        .total_collateral
        .checked_add(amount)
        .ok_or(ErrorCode::AdditionOverflow)?;
    user_account.available_collateral = user_account
        .available_collateral
        .checked_add(amount)
        .ok_or(ErrorCode::AdditionOverflow)?;

    // Aggregate claims counter (pro-rata withdrawal denominator).
    ctx.accounts.config.total_claims =
        crate::risk::apply_claims_delta(ctx.accounts.config.total_claims, amount as i128);

    Ok(())
}
