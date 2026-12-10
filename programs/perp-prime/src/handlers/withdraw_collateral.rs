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
        mut,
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

    require!(amount_to_withdraw > 0, ErrorCode::InvalidOrderQuantity);
    require!(
        user_account.available_collateral >= amount_to_withdraw,
        ErrorCode::InsufficientCollateral
    );

    // Pro-rata payout. When aggregate claims exceed the vault's token
    // balance the venue is undercollateralised: instead of paying early
    // withdrawers in full until the vault drains (and failing the rest),
    // every withdrawal pays the coverage fraction
    // `vault / total_claims`. The claim is debited by the full requested
    // amount; the forgiven remainder is socialised bad debt and draws down
    // the same `uncovered_bad_debt` counter ADL absorbs (bounded by it, so
    // the two mechanisms together socialise at most the recorded debt).
    // A payout that rounds to zero fails cleanly and preserves the claim.
    let requested = amount_to_withdraw;
    let payout = crate::risk::prorata_payout(
        requested,
        ctx.accounts.vault.amount,
        ctx.accounts.config.total_claims,
    );
    require!(payout > 0, ErrorCode::InsufficientVaultLiquidity);
    let forgiven = requested - payout;
    if forgiven > 0 {
        let drawdown = forgiven.min(ctx.accounts.config.uncovered_bad_debt);
        ctx.accounts.config.uncovered_bad_debt -= drawdown;
        msg!(
            "withdraw: requested {} payout {} forgiven {} (bad-debt drawdown {})",
            requested,
            payout,
            forgiven,
            drawdown
        );
    } else {
        msg!("withdraw: requested {} payout {}", requested, payout);
    }

    user_account.available_collateral = user_account
        .available_collateral
        .checked_sub(amount_to_withdraw)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
    user_account.total_collateral = user_account
        .total_collateral
        .checked_sub(amount_to_withdraw)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
    ctx.accounts.config.total_claims = crate::risk::apply_claims_delta(
        ctx.accounts.config.total_claims,
        -(amount_to_withdraw as i128),
    );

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
        payout,
        ctx.accounts.vault_mint.decimals,
    )?;

    Ok(())
}
