use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;
use bytemuck::checked::try_from_bytes;

use crate::{
    error::ErrorCode, CANCEL_EVENT, CancelEventPod, EventQueueAccount, FILL_EVENT, FillEventPod,
    GlobalConfig, Market, OpenOrdersAccount, OrderStatus, PositionStatus, UserAccount,
    UserPosition,
};
use crate::risk::long_delta;

#[derive(Accounts)]
pub struct ConsumeEvents<'info> {
    #[account(mut)]
    pub cranker: Signer<'info>,

    #[account(
        mut,
        seeds = [b"config"],
        bump = config.config_bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        mut,
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref()
        ],
        bump = market.market_bump,
    )]
    pub market: Account<'info, Market>,

    #[account(
        mut,
        seeds = [
            b"event_queue",
            market.key().as_ref(),
        ],
        bump = market.event_queue_bump,
    )]
    pub event_queue: AccountLoader<'info, EventQueueAccount>,

    pub base_mint: InterfaceAccount<'info, Mint>,
    pub quote_mint: InterfaceAccount<'info, Mint>,
}

pub fn consume_event<'info>(
    ctx: Context<'_, '_, 'info, 'info, ConsumeEvents<'info>>,
    max_events: u64,
) -> Result<()> {
    let mut event_queue = ctx.accounts.event_queue.load_mut()?;
    let config = &mut ctx.accounts.config;
    let market = &mut ctx.accounts.market;
    let clock = Clock::get()?;
    let current_ts = clock.unix_timestamp as i128;

    // Advance the funding index up to "now" before settling any fills.
    market.advance_funding_index(current_ts)?;

    let market_key = market.key();
    let limit = std::cmp::min(event_queue.header.count, max_events);

    for _ in 0..limit {
        let event = match event_queue.peek()? {
            Some(item) => item,
            None => break,
        };

        let raw_bytes = bytemuck::bytes_of(&event.raw);

        match event.raw.tag {
            FILL_EVENT => {
                let fill: &FillEventPod =
                    try_from_bytes(raw_bytes).map_err(|_| error!(ErrorCode::InvalidEventType))?;

                let maker_pk = Pubkey::new_from_array(fill.maker);
                let taker_pk = Pubkey::new_from_array(fill.taker);

                // Settle accrued funding before the position changes.
                settle_funding(ctx.remaining_accounts, market, &market_key, maker_pk, config)?;
                settle_funding(ctx.remaining_accounts, market, &market_key, taker_pk, config)?;

                // taker_side == 0 (BID) => taker bought (long), maker sold (short).
                let taker_is_short = fill.taker_side == 1;
                let maker_is_short = !taker_is_short;

                let maker_order_id =
                    (fill.maker_order_id[0] as u128) | ((fill.maker_order_id[1] as u128) << 64);
                let taker_order_id =
                    (fill.taker_order_id[0] as u128) | ((fill.taker_order_id[1] as u128) << 64);

                // Release each side's pro-rata margin before applying the fill.
                let maker_margin = release_order_margin(
                    ctx.remaining_accounts,
                    market_key,
                    maker_pk,
                    maker_order_id,
                    fill.quantity,
                )?;
                let taker_margin = release_order_margin(
                    ctx.remaining_accounts,
                    market_key,
                    taker_pk,
                    taker_order_id,
                    fill.quantity,
                )?;

                // A fill must not mint collateral. If the losing side cannot
                // cover its whole loss, only pay the winner what the loser
                // actually had — the rest is bad debt, not a vault subsidy.
                let (maker_profit_cap, taker_profit_cap) = profit_caps(
                    ctx.remaining_accounts,
                    &market_key,
                    maker_pk,
                    taker_pk,
                    fill.quantity,
                    fill.price,
                    maker_is_short,
                    taker_is_short,
                )?;

                let maker_oi_delta = apply_fill(
                    ctx.remaining_accounts,
                    &market_key,
                    maker_pk,
                    fill.quantity,
                    fill.price,
                    maker_is_short,
                    maker_margin,
                    maker_profit_cap,
                    config,
                )?;
                market.apply_open_interest(maker_oi_delta);

                let taker_oi_delta = apply_fill(
                    ctx.remaining_accounts,
                    &market_key,
                    taker_pk,
                    fill.quantity,
                    fill.price,
                    taker_is_short,
                    taker_margin,
                    taker_profit_cap,
                    config,
                )?;
                market.apply_open_interest(taker_oi_delta);

                msg!("filled: price {} qty {}", fill.price, fill.quantity);
            }
            CANCEL_EVENT => {
                let cancel_event: &CancelEventPod =
                    try_from_bytes(raw_bytes).map_err(|_| error!(ErrorCode::InvalidEventType))?;

                let user_pk = Pubkey::new_from_array(cancel_event.owner);

                let (open_orders_pda, _) = Pubkey::find_program_address(
                    &[b"open_orders", user_pk.as_ref(), market_key.as_ref()],
                    &crate::ID,
                );

                // Missing account aborts the whole consume so the event is
                // not popped unrefunded. A missing *order* inside an existing
                // account is fine: a duplicate cancel after the slot was
                // freed is a no-op (refund already happened).
                let open_orders_info = match find_account(ctx.remaining_accounts, open_orders_pda)
                {
                    Some(info) => info,
                    None => return Err(error!(ErrorCode::OrderNotFound)),
                };
                {
                    let loader: AccountLoader<'_, OpenOrdersAccount> =
                        AccountLoader::try_from(open_orders_info)?;
                    let mut oo = loader.load_mut()?;

                    let order_id = (cancel_event.order_id[0] as u128)
                        | ((cancel_event.order_id[1] as u128) << 64);

                    if let Ok(order_idx) = oo.find_order_by_order_id(order_id) {
                        let locked_margin = oo.orders[order_idx].locked_margin;
                        let order = &mut oo.orders[order_idx];
                        // The order is off the book and its margin has been
                        // released, so the slot can be reused immediately.
                        // Leaving it in CANCELLED would permanently consume one
                        // of the 64 slots in this account.
                        order.set_status(OrderStatus::FREE);
                        order.order_id = [0u8; 16];
                        order.quantity = 0;
                        order.locked_margin = 0;
                        oo.client_order_ids[order_idx] = 0;

                        refund_locked_margin(ctx.remaining_accounts, user_pk, locked_margin)?;
                    }
                }
            }
            _ => {
                msg!("unknown event tag");
            }
        }

        // Consume the event so it is never processed twice.
        event_queue.pop()?;
    }

    Ok(())
}

fn find_account<'info>(
    remaining: &'info [AccountInfo<'info>],
    key: Pubkey,
) -> Option<&'info AccountInfo<'info>> {
    remaining.iter().find(|acc| acc.key() == key)
}

/// Reduce a resting order by `filled_qty`, returning the margin released by the
/// fill. Divides by the *pre-fill* quantity so a full fill cannot divide by zero.
fn release_order_margin<'info>(
    remaining: &'info [AccountInfo<'info>],
    market_key: Pubkey,
    user_key: Pubkey,
    order_id: u128,
    filled_qty: u64,
) -> Result<u64> {
    let (open_orders_pda, _) = Pubkey::find_program_address(
        &[b"open_orders", user_key.as_ref(), market_key.as_ref()],
        &crate::ID,
    );

    // Fail loudly instead of settling with zero margin: the caller pops the
    // event only on success, so a missing account must abort (and be retried
    // with the right accounts) rather than silently stranding locked margin.
    let open_orders_info = match find_account(remaining, open_orders_pda) {
        Some(acc) => acc,
        None => return Err(error!(ErrorCode::OrderNotFound)),
    };

    let loader: AccountLoader<'_, OpenOrdersAccount> = AccountLoader::try_from(open_orders_info)?;
    let mut oo = loader.load_mut()?;

    let order_idx = oo.find_order_by_order_id(order_id)?;
    let order = &mut oo.orders[order_idx];

    require!(order.quantity >= filled_qty, ErrorCode::InvalidOrderQuantity);

    let original_qty = order.quantity;
    let margin_release = (filled_qty as u128)
        .checked_mul(order.locked_margin as u128)
        .ok_or(error!(ErrorCode::MathError))?
        .checked_div(original_qty as u128)
        .ok_or(error!(ErrorCode::DivisonUnderFlow))? as u64;

    order.quantity = order
        .quantity
        .checked_sub(filled_qty)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
    order.locked_margin = order
        .locked_margin
        .checked_sub(margin_release)
        .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;

    if order.quantity == 0 {
        let idx = order_idx;
        // Fully filled: the slot is done. Recycle it so a long-lived trader or
        // market maker cannot exhaust the 64 slots in this account.
        oo.orders[idx].set_status(OrderStatus::FREE);
        oo.orders[idx].order_id = [0u8; 16];
        oo.orders[idx].locked_margin = 0;
        oo.client_order_ids[idx] = 0;
    }

    // The margin leaves "locked" and will be attached to the position.
    debit_locked(remaining, user_key, margin_release)?;

    Ok(margin_release)
}

/// Realised PnL one side of a fill would produce, without mutating anything.
/// Mirrors the maths in `apply_fill`.
fn preview_realized_pnl(position: &UserPosition, qty: u64, price: u64, is_short: bool) -> i128 {
    let old_qty = position.quantity;
    let delta: i128 = if is_short {
        -(qty as i128)
    } else {
        qty as i128
    };
    if old_qty == 0 || (old_qty > 0) == (delta > 0) {
        return 0;
    }
    let closed = old_qty.unsigned_abs().min(qty);
    let old_sign: i128 = if old_qty > 0 { 1 } else { -1 };
    ((price as i128) - position.avg_entry_price as i128)
        .saturating_mul(old_sign)
        .saturating_mul(closed as i128)
        / crate::PRICE_SCALE
}

fn read_position<'info>(
    remaining: &'info [AccountInfo<'info>],
    market_key: &Pubkey,
    owner_pk: Pubkey,
) -> Result<Account<'info, UserPosition>> {
    let (position_pda, _) = Pubkey::find_program_address(
        &[b"user_position", owner_pk.as_ref(), market_key.as_ref()],
        &crate::ID,
    );
    let info = find_account(remaining, position_pda).ok_or(error!(ErrorCode::OrderNotFound))?;
    Account::<UserPosition>::try_from(info)
}

fn read_total_collateral<'info>(
    remaining: &'info [AccountInfo<'info>],
    owner_pk: Pubkey,
) -> Result<u64> {
    let (pda, _) = Pubkey::find_program_address(&[b"user_account", owner_pk.as_ref()], &crate::ID);
    let info = find_account(remaining, pda).ok_or(error!(ErrorCode::UserAccountNotFound))?;
    let ua = Account::<UserAccount>::try_from(info)?;
    Ok(ua.total_collateral)
}

/// Cap the payout of a profitable side when its losing counterparty cannot
/// cover the full loss.
///
/// A normal fill is left untouched (returning `i128::MAX`). Only an insolvent
/// loser — the exact shape of the book-mark drain — reduces the winner's
/// credit to the collateral the loser actually has. The uncovered remainder is
/// bad debt: it is simply not paid, so the shared vault cannot be drained by
/// repeatedly printing book-market profit.
fn profit_caps<'info>(
    remaining: &'info [AccountInfo<'info>],
    market_key: &Pubkey,
    maker_pk: Pubkey,
    taker_pk: Pubkey,
    qty: u64,
    price: u64,
    maker_is_short: bool,
    taker_is_short: bool,
) -> Result<(i128, i128)> {
    let maker_position = read_position(remaining, market_key, maker_pk)?;
    let maker_pnl = preview_realized_pnl(&maker_position, qty, price, maker_is_short);
    let taker_position = read_position(remaining, market_key, taker_pk)?;
    let taker_pnl = preview_realized_pnl(&taker_position, qty, price, taker_is_short);

    let mut maker_cap = i128::MAX;
    let mut taker_cap = i128::MAX;

    if maker_pnl > 0 && taker_pnl < 0 {
        let cover = read_total_collateral(remaining, taker_pk)?;
        if let Some(cap) = insolvent_profit_cap(maker_pnl, taker_pnl, cover) {
            msg!("bad debt: maker profit capped at {} (taker loss {})", cap, taker_pnl);
            maker_cap = cap;
        }
    } else if taker_pnl > 0 && maker_pnl < 0 {
        let cover = read_total_collateral(remaining, maker_pk)?;
        if let Some(cap) = insolvent_profit_cap(taker_pnl, maker_pnl, cover) {
            msg!("bad debt: taker profit capped at {} (maker loss {})", cap, maker_pnl);
            taker_cap = cap;
        }
    }

    Ok((maker_cap, taker_cap))
}

/// A profitable side may be paid in full unless the losing side's loss exceeds
/// the collateral it actually holds. In that case the payout is capped at the
/// collateral available; the rest is bad debt and must not be minted.
fn insolvent_profit_cap(winner_pnl: i128, loser_pnl: i128, loser_collateral: u64) -> Option<i128> {
    if winner_pnl > 0 && loser_pnl < 0 && loser_pnl.unsigned_abs() > loser_collateral as u128 {
        Some(loser_collateral as i128)
    } else {
        None
    }
}

/// Apply a fill to a user's position, returning the change in total long open
/// interest so the caller can fold it into `Market::open_interest`.
fn apply_fill<'info>(
    remaining: &'info [AccountInfo<'info>],
    market_key: &Pubkey,
    owner_pk: Pubkey,
    qty: u64,
    price: u64,
    is_short: bool,
    margin_delta: u64,
    profit_cap: i128,
    config: &mut GlobalConfig,
) -> Result<i128> {
    let (position_pda, _) = Pubkey::find_program_address(
        &[b"user_position", owner_pk.as_ref(), market_key.as_ref()],
        &crate::ID,
    );

    let position_info = match find_account(remaining, position_pda) {
        Some(acc) => acc,
        None => return Err(error!(ErrorCode::OrderNotFound)),
    };

    let mut position = Account::<UserPosition>::try_from(position_info)?;

    let old_qty = position.quantity;
    let delta: i64 = if is_short {
        0i64.checked_sub(qty as i64).ok_or(error!(ErrorCode::MathError))?
    } else {
        qty as i64
    };
    let new_qty = old_qty.checked_add(delta).ok_or(error!(ErrorCode::MathError))?;

    let same_side = old_qty == 0 || (old_qty > 0) == (delta > 0);

    if same_side {
        // Opening or increasing: weighted-average entry, margin added.
        let new_entry = if old_qty == 0 {
            price
        } else {
            let old_abs = old_qty.unsigned_abs() as u128;
            let add_abs = qty as u128;
            let old_val = old_abs
                .checked_mul(position.avg_entry_price as u128)
                .ok_or(error!(ErrorCode::MultiplicationError))?;
            let new_val = add_abs
                .checked_mul(price as u128)
                .ok_or(error!(ErrorCode::MultiplicationError))?;
            (old_val
                .checked_add(new_val)
                .ok_or(error!(ErrorCode::AdditionOverflow))?
                .checked_div(old_abs + add_abs)
                .ok_or(error!(ErrorCode::DivisonUnderFlow))?) as u64
        };

        position.avg_entry_price = new_entry;
        position.quantity = new_qty;
        position.collateral = position
            .collateral
            .checked_add(margin_delta)
            .ok_or(error!(ErrorCode::AdditionOverflow))?;
    } else {
        // Reducing or flipping.
        let old_abs = old_qty.unsigned_abs();
        let closed = old_abs.min(qty);
        let old_sign: i128 = if old_qty > 0 { 1 } else { -1 };

        let mut realized_pnl = (price as i128)
            .checked_sub(position.avg_entry_price as i128)
            .ok_or(error!(ErrorCode::SubtractionUnderFlow))?
            .checked_mul(old_sign)
            .ok_or(error!(ErrorCode::MultiplicationError))?
            .checked_mul(closed as i128)
            .ok_or(error!(ErrorCode::MultiplicationError))?
            .checked_div(crate::PRICE_SCALE)
            .ok_or(error!(ErrorCode::DivisonUnderFlow))?;

        // Never pay a winner more than the losing side could actually cover.
        if realized_pnl > 0 {
            realized_pnl = realized_pnl.min(profit_cap);
        }

        // Release the *position's* margin pro-rata, not the incoming order's
        // margin. A reducing order can have more margin locked than the
        // position it closes (different leverage, or a larger reduce-only
        // order), and subtracting the order margin from the position used to
        // underflow and wedge the event queue.
        let released_margin = if old_abs == 0 {
            0
        } else {
            (position.collateral as u128)
                .checked_mul(closed as u128)
                .ok_or(error!(ErrorCode::MathError))?
                .checked_div(old_abs as u128)
                .ok_or(error!(ErrorCode::DivisonUnderFlow))? as u64
        };

        if qty > old_abs {
            // Close the whole old position, then open the residual at `price`.
            // Only the residual's pro-rata share of the incoming margin stays
            // as position collateral; the excess returns to available balance
            // instead of over-collateralising the smaller residual position.
            let remaining_qty = qty - old_abs;
            let residual_margin = (margin_delta as u128)
                .checked_mul(remaining_qty as u128)
                .ok_or(error!(ErrorCode::MultiplicationError))?
                .checked_div(qty as u128)
                .ok_or(error!(ErrorCode::DivisonUnderFlow))? as u64;
            let excess_margin = margin_delta - residual_margin;
            credit_user_account(
                remaining,
                owner_pk,
                position.collateral as i128 + realized_pnl + excess_margin as i128,
                realized_pnl,
                config,
            )?;
            position.collateral = residual_margin;
            position.avg_entry_price = price;
            position.quantity = if is_short {
                -(remaining_qty as i64)
            } else {
                remaining_qty as i64
            };
        } else {
            // Pure reduction.
            position.collateral = position
                .collateral
                .checked_sub(released_margin)
                .ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
            position.quantity = new_qty;
            // The position gives back its pro-rata margin; the margin that was
            // locked for this (now filled) order also returns to the trader.
            credit_user_account(
                remaining,
                owner_pk,
                released_margin as i128 + margin_delta as i128 + realized_pnl,
                realized_pnl,
                config,
            )?;
        }
    }

    if position.quantity == 0 {
        position.status = PositionStatus::Active;
        position.avg_entry_price = 0;
        position.collateral = 0;
    }

    position.exit(&crate::ID)?;

    Ok(long_delta(old_qty, new_qty))
}

fn debit_locked<'info>(
    remaining: &'info [AccountInfo<'info>],
    owner_pk: Pubkey,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    with_user_account(remaining, owner_pk, |ua| {
        ua.locked_collateral = ua.locked_collateral.saturating_sub(amount);
        Ok(())
    })
}

fn refund_locked_margin<'info>(
    remaining: &'info [AccountInfo<'info>],
    owner_pk: Pubkey,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    with_user_account(remaining, owner_pk, |ua| {
        ua.locked_collateral = ua.locked_collateral.saturating_sub(amount);
        ua.available_collateral = ua.available_collateral.saturating_add(amount);
        Ok(())
    })
}

/// Credit realised PnL (and released margin where applicable) to spendable collateral.
fn credit_user_account<'info>(
    remaining: &'info [AccountInfo<'info>],
    owner_pk: Pubkey,
    available_delta: i128,
    total_delta: i128,
    config: &mut GlobalConfig,
) -> Result<()> {
    with_user_account(remaining, owner_pk, |ua| {
        let total_before = ua.total_collateral;
        ua.available_collateral = (ua.available_collateral as i128)
            .checked_add(available_delta)
            .ok_or(error!(ErrorCode::AdditionOverflow))?
            .max(0) as u64;
        ua.total_collateral = (ua.total_collateral as i128)
            .checked_add(total_delta)
            .ok_or(error!(ErrorCode::AdditionOverflow))?
            .max(0) as u64;
        // Fold the *actual* applied delta (post-clamp) into the aggregate
        // claims counter so it tracks Σ total_collateral exactly.
        let actual_delta = ua.total_collateral as i128 - total_before as i128;
        config.total_claims =
            crate::risk::apply_claims_delta(config.total_claims, actual_delta);
        Ok(())
    })
}

fn with_user_account<'info, F>(
    remaining: &'info [AccountInfo<'info>],
    owner_pk: Pubkey,
    f: F,
) -> Result<()>
where
    F: FnOnce(&mut UserAccount) -> Result<()>,
{
    let (user_account_pda, _) =
        Pubkey::find_program_address(&[b"user_account", owner_pk.as_ref()], &crate::ID);

    let info = match find_account(remaining, user_account_pda) {
        Some(acc) => acc,
        None => return Err(error!(ErrorCode::UserAccountNotFound)),
    };

    let mut ua = Account::<UserAccount>::try_from(info)?;
    f(&mut ua)?;
    ua.exit(&crate::ID)?;
    Ok(())
}

pub fn settle_funding<'info>(
    remaining_accounts: &'info [AccountInfo<'info>],
    market: &Market,
    market_key: &Pubkey,
    user_pk: Pubkey,
    config: &mut GlobalConfig,
) -> Result<()> {
    let (expected_pda, _) = Pubkey::find_program_address(
        &[b"user_position", user_pk.as_ref(), market_key.as_ref()],
        &crate::ID,
    );

    let position_info = match find_account(remaining_accounts, expected_pda) {
        Some(acc) => acc,
        None => return Ok(()),
    };

    let mut position = Account::<UserPosition>::try_from(position_info)?;

    // Settle against position collateral, then mirror the exact delta into
    // `total_collateral`. Skipping the mirror (the previous behaviour) left
    // funding payers with phantom total claims and receivers understated, so
    // the fill profit-cap read a corrupted cover number.
    let total_delta = position.settle_funding(market.cummulative_funding_rate);
    position.exit(&crate::ID)?;

    if total_delta != 0 {
        credit_user_account(remaining_accounts, user_pk, 0, total_delta, config)?;
    }

    Ok(())
}

#[cfg(test)]
mod oi_tests {
    use crate::risk::long_delta;

    #[test]
    fn opening_a_position_adds_open_interest() {
        // Buyer goes flat -> long 10; seller goes flat -> short 10.
        assert_eq!(long_delta(0, 10) + long_delta(0, -10), 10);
    }

    #[test]
    fn reducing_positions_removes_open_interest() {
        // Buyer was short 5 and buys 3 (short -> 2); seller was long 10 and sells 3 (10 -> 7).
        assert_eq!(long_delta(-5, -2) + long_delta(10, 7), -3);
    }

    #[test]
    fn transfer_between_holders_keeps_open_interest_flat() {
        // An existing long sells 3 to a new long buyer: no new exposure.
        assert_eq!(long_delta(10, 7) + long_delta(0, 3), 0);
    }

    #[test]
    fn flipping_through_zero_updates_each_side() {
        // Short 2 flips to long 3; counterpart long 3 flips to short 2.
        assert_eq!(long_delta(-2, 3) + long_delta(3, -2), 0);
        // Long 2 flips to short 3 (sells 5); a flat buyer takes the 5.
        assert_eq!(long_delta(2, -3) + long_delta(0, 5), 3);
    }
}

#[cfg(test)]
mod profit_cap_tests {
    use super::insolvent_profit_cap;

    #[test]
    fn solvent_loser_pays_the_winner_in_full() {
        // Winner +100, loser -100 with 100 collateral: fully covered.
        assert_eq!(insolvent_profit_cap(100, -100, 100), None);
    }

    #[test]
    fn undercollateralised_loser_caps_the_winner() {
        // The drain shape: winner +100, loser -100 but only 5 collateral.
        assert_eq!(insolvent_profit_cap(100, -100, 5), Some(5));
    }

    #[test]
    fn loser_with_zero_collateral_pays_nothing() {
        assert_eq!(insolvent_profit_cap(100, -100, 0), Some(0));
    }

    #[test]
    fn no_cap_when_there_is_no_profitable_side() {
        // Both losing, or both winning: no cross-subsidy decision to make.
        assert_eq!(insolvent_profit_cap(-10, -10, 5), None);
        assert_eq!(insolvent_profit_cap(10, 10, 5), None);
        assert_eq!(insolvent_profit_cap(10, 0, 0), None);
    }
}
