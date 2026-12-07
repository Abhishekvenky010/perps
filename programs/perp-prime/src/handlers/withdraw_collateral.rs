use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked},
};

use crate::{error::ErrorCode, GlobalConfig, UserAccount};

#[derive(Accounts)]
pub struct WithdrawCollateral<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        associated_token::authority = owner,
        associated_token::mint = vault_mint,
    )]
    pub user_ata: InterfaceAccount<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"user_account", owner.key().as_ref()],
        bump = user_account.bump,
        has_one = owner @ ErrorCode::InvalidOwner,
    )]
    pub user_account: Account<'info, UserAccount>,

    #[account(
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        address = config.vault @ ErrorCode::IncorrectVault,
    )]
    pub vault: InterfaceAccount<'info, TokenAccount>,

    #[account(
        address = config.vault_mint @ ErrorCode::VaultMintMismatch,
    )]
    pub vault_mint: InterfaceAccount<'info, Mint>,

    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

pub fn withdraw_collateral(
    ctx: Context<WithdrawCollateral>,
    amount_to_withdraw: u64,
) -> Result<()> {
    let user_account = &mut ctx.accounts.user_account;

    require!(
        user_account.available_collateral >= amount_to_withdraw,
        ErrorCode::InsufficientCollateral
    );

    user_account.available_collateral = user_account
        .available_collateral
        .checked_sub(amount_to_withdraw)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
    user_account.total_collateral = user_account
        .total_collateral
        .checked_sub(amount_to_withdraw)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;

    let config_key = ctx.accounts.config.key();
    let seeds: &[&[u8]] = &[b"config", &[ctx.accounts.config.config_bump]];
    let signer: &[&[&[u8]]] = &[seeds];
    let _ = config_key;

    let cpi_accounts = TransferChecked {
        from: ctx.accounts.vault.to_account_info(),
        mint: ctx.accounts.vault_mint.to_account_info(),
        to: ctx.accounts.user_ata.to_account_info(),
        authority: ctx.accounts.config.to_account_info(),
    };
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            cpi_accounts,
            signer,
        ),
        amount_to_withdraw,
        ctx.accounts.vault_mint.decimals,
    )?;

    Ok(())
}
