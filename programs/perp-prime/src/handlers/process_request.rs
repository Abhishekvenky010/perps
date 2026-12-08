use core::time;
use std::cell::RefMut;

use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;
use bytemuck::{bytes_of, checked::cast};

use crate::{oracle, risk, AnyEvent, CancelEventPod, EventQueueAccount, EventQueueEntry, FillEventPod, GlobalConfig, Market, OpenOrdersAccount, OrderSide, OrderStatus, RequestItem, RequestQueueAccount, RequestType, Slab, SlabNode, array_to_pubkey, error::ErrorCode, pubkey_to_array};

fn emit_fill_event(
    event_queue: &mut std::cell::RefMut<'_, EventQueueAccount>,
    maker: Pubkey,
    maker_order_id: u128,
    taker_order_id: u128,
    price: u64,
    quantity: u64,
    taker: Pubkey,
    taker_side: u8,
) -> Result<()> {
   let fill = FillEventPod::new(
        maker, 
        maker_order_id, 
        taker_order_id, 
        price, 
        quantity, 
        taker, 
        taker_side
    );
    // let fill_bytes = bytes_of(&fill);
    // let mut raw = [0u8;112];
    // raw[..fill_bytes.len()].copy_from_slice(fill_bytes);

    let raw_event:AnyEvent = cast(fill);

    let item = EventQueueEntry {
        raw:raw_event,
        timestamp: Clock::get()?.unix_timestamp,
    };

    event_queue.push(&item);
    Ok(())
}


fn process_fill<'info>(
    bids: &mut [u8],
    event_queue: &mut std::cell::RefMut<'_, EventQueueAccount>,
    taker_order: &mut RequestItem,
    max_bid_idx: u64,
    mut max_bid: SlabNode, 
    market: &mut Account<'info,Market>,
) -> Result<()> {
    let filled_qty = if max_bid.quantity > taker_order.quantity {
        taker_order.quantity
    } else {
        max_bid.quantity
    };

    if max_bid.quantity > filled_qty {
        max_bid.quantity = max_bid.quantity.checked_sub(filled_qty).ok_or(error!(ErrorCode::SubtractionUnderFlow))?;
        Slab::write_node(bids, max_bid_idx, &max_bid)?;
    } else {
        Slab::remove_by_key(bids, max_bid.key)?;
    }

    taker_order.quantity = taker_order.quantity.checked_sub(filled_qty).ok_or(error!(ErrorCode::MathError))?;

    let price = get_price_from_order_id(max_bid.order_id);
    market.last_price = price;
    market.last_traded_ts = Clock::get()?.unix_timestamp;
    market.last_funding_time = Clock::get()?.unix_timestamp as i128;

    emit_fill_event(
        event_queue,
        array_to_pubkey(max_bid.owner),           
        max_bid.order_id,
        taker_order.order_id,        
        Slab::get_price_from_key(max_bid.key),
        filled_qty,
        taker_order.user,
        taker_order.order_side,  
    )?;

    Ok(())
}


#[derive(Accounts)]
pub struct ProcessRequest<'info>{
    
    #[account(mut)]
    pub signer : Signer<'info>,

    #[account(
        seeds = [
           b"config" 
        ],
        bump = config.config_bump
    )]
    pub config : Account<'info,GlobalConfig>,

    pub base_mint: InterfaceAccount<'info, Mint>,

    #[account(
        constraint = quote_mint.key() == config.vault_mint @ErrorCode::VaultMintMismatch,
    )]
    pub quote_mint: InterfaceAccount<'info, Mint>,

    #[account(
        mut,
        seeds = [
            b"market",
            base_mint.key().as_ref(),
            quote_mint.key().as_ref()
        ],
        bump = market.market_bump,
    )]
    pub market : Account<'info,Market>,

    #[account(
        mut,
        seeds = [
            b"request_queue",
            market.key().as_ref(),
        ],
        bump = market.request_queue_bump,
    )]
    pub request_queue: AccountLoader<'info,RequestQueueAccount>,

    #[account(
        mut,
        seeds = [
            b"event_queue",
            market.key().as_ref(),
        ],
        bump = market.event_queue_bump,
    )]
    pub event_queue: AccountLoader<'info,EventQueueAccount>,

    /// CHECK:
    #[account(
        mut,
        seeds = [
            b"bids",
            market.key().as_ref(),
        ],
        bump = market.bids_bump,
    )]
    pub bids: UncheckedAccount<'info>,

    /// CHECK:
    #[account(
        mut,
        seeds = [
            b"asks",
            market.key().as_ref(),
        ],
        bump = market.asks_bump
    )]
    pub asks: UncheckedAccount<'info>,

    // This is provided by cranker by peeking the request Queue. Also we don't need the userAccount, cuz lock phle kar diya hai and unlocking and settling wagara consume_event mai hoga 
    #[account(
        mut,
        // should cranker provide the user also
        // seeds = [
        //     b"open_orders",
        //     owner.key().as_ref(),
        //     market.key().as_ref()
        // ],
        // bump = open_orders_account.bump,
    )]
    pub open_orders_account: AccountLoader<'info,OpenOrdersAccount>,

    /// CHECK: validated in `oracle::read_price` against the Pyth program owners.
    pub price_update: UncheckedAccount<'info>,
}

const BID: u8 = 0;
const ASK: u8 = 1;
const MARKET_ORDER:u8 = 0;
const LIMIT_ORDER:u8 = 1;
const OPEN : u8 = 0;
const CANCEL : u8 = 1;
const LIQUIDATION :u8 = 2;

pub fn process_request(ctx:Context<ProcessRequest>,pair:String)->Result<()>{

    let mut request_queue = ctx.accounts.request_queue.load_mut()?;
    let mut event_queue: std::cell::RefMut<'_, EventQueueAccount> = ctx.accounts.event_queue.load_mut()?;

    let mut bids = ctx.accounts.bids.try_borrow_mut_data()?;
    let mut asks = ctx.accounts.asks.try_borrow_mut_data()?;

    let mut open_orders_account: std::cell::RefMut<'_, OpenOrdersAccount> = ctx.accounts.open_orders_account.load_mut()?;

    let peeked_value = request_queue.peek()?;

    let mut market = &mut ctx.accounts.market;

    let taker_order = match peeked_value {
        Some(item)=>item,
        None => return Ok(())
    };

    require_keys_eq!(taker_order.user, open_orders_account.owner, ErrorCode::InvalidOwner);
    require_keys_eq!(open_orders_account.market, market.key());

    let clock = Clock::get()?;
    let current_ts = clock.unix_timestamp as i128;

    // First request ever: anchor the funding clock.
    if market.last_funding_time == 0 {
        market.last_funding_time = current_ts;
    }

    let time_elapsed = current_ts
        .checked_sub(market.last_funding_time)
        .unwrap_or(0);

    if time_elapsed > 0 {
        let funding_added = market
            .current_funding_velocity
            .checked_mul(time_elapsed)
            .ok_or(error!(ErrorCode::MathError))?;
        market.cummulative_funding_rate = market
            .cummulative_funding_rate
            .checked_add(funding_added)
            .ok_or(error!(ErrorCode::AdditionOverflow))?;

        // Advance the funding clock so the same interval is never charged twice.
        market.last_funding_time = current_ts;
    }

    // Read the mark before matching so the sandbox circuit breaker can reject
    // a fill. Only new exposure is halted: cancels and liquidations must always
    // clear, which is also how a halted market re-anchors to a new price.
    //
    // A zero feed id means the market is order-book priced: the last traded
    // price is the only mark the protocol has, and the creator's fresh quotes
    // seed it. No Pyth account is read in that mode.
    let is_book_priced = market.oracle_price_feed == Pubkey::default();
    let oracle_price = if is_book_priced {
        market.last_price
    } else {
        oracle::read_price(
            &ctx.accounts.price_update.to_account_info(),
            market.oracle_price_feed.to_bytes(),
        )?
    };

    if taker_order.request_type == OPEN {
        // On a book-priced market the trade prints at the resting maker's
        // price, so that is what the breaker must measure. A limit order that
        // does not cross is not a price observation and is always allowed.
        let (reference, candidate, live) = if is_book_priced {
            let print_price = book_print_price(&taker_order, &bids, &asks)?;
            let recent = clock
                .unix_timestamp
                .saturating_sub(market.last_traded_ts)
                <= 60;
            (market.last_price, print_price, recent)
        } else {
            (market.last_oracle_price, oracle_price, true)
        };

        if candidate > 0
            && live
            && risk::circuit_breaker_tripped(
                reference,
                candidate,
                market.circuit_breaker_bps,
            )
        {
            msg!(
                "circuit breaker: mark {} vs last {} exceeds {} bps",
                candidate,
                reference,
                market.circuit_breaker_bps
            );

            // Reject this order, but never wedge the FIFO queue: a failed
            // instruction would leave the same request at the head forever and
            // block every cancel behind it. Emit a cancel event instead so the
            // margin is refunded off the same path as a normal cancel.
            let rejected_qty = open_orders_account
                .find_order_by_order_id(taker_order.order_id)
                .map(|idx| open_orders_account.orders[idx].quantity)
                .unwrap_or(0);
            let cancel_event = CancelEventPod::new(
                taker_order.order_id,
                pubkey_to_array(taker_order.user),
                rejected_qty,
            );
            let item = EventQueueEntry {
                raw: cast(cancel_event),
                timestamp: Clock::get()?.unix_timestamp,
            };
            event_queue.push(&item)?;
            request_queue.pop()?;
            // The reference is intentionally left stale: the market stays
            // paused for new exposure until a cancel or liquidation re-anchors
            // it (or the 60s discovery window expires for book-priced markets).
            return Ok(());
        }
    }

    match taker_order.request_type {
        OPEN => {
            handle_place_order(&taker_order, &mut open_orders_account, &mut *bids, &mut *asks, &mut event_queue,&mut market)?;
        },
        CANCEL =>{
            handle_cancel_order(&taker_order, &mut open_orders_account, &mut *bids, &mut *asks, &mut event_queue)?;
        },
        LIQUIDATION =>{
            handle_place_order(&taker_order, &mut open_orders_account, &mut *bids, &mut *asks, &mut event_queue, &mut market)?;
        },
        _=>{
            msg!("Invalid Request Type")
        }
    }

    request_queue.pop()?;

    // Funding is priced off the live Pyth mark versus the last traded price.
    // Book-priced markets have no oracle observation to record; `last_price`
    // is advanced by every fill in `process_fill`.
    if !is_book_priced {
        market.last_oracle_price = oracle_price;
    }

    // Funding accrual is intentionally disabled in this build. The original
    // premium-based velocity mixed raw price units with a 1e9 scale, so the
    // funding index grew by ~1e13 per second and swamped position collateral.
    // Re-enable once the index is defined over notional rather than price.
    market.funding_rate = 0;
    market.current_funding_velocity = 0;

    Ok(())
}

// TODO: Market order are IOC, so it doesn't actually mean to store them in the tree, reject the order for the remaining quantity.
fn handle_place_order<'info>(
    request_item:&RequestItem,
    open_orders_account: &mut RefMut<'_, OpenOrdersAccount>,
    bids: &mut [u8],
    asks: &mut [u8],
    event_queue: &mut RefMut<'_, EventQueueAccount>,
    market: &mut Account<'info,Market>,
)->Result<()>{

    let is_liquidating = request_item.request_type == LIQUIDATION;

    let order_idx = open_orders_account.find_order_by_order_id(request_item.order_id)?;
    let order = &mut open_orders_account.orders[order_idx];

    // For liquidation, we are not doing this sanity check cuz , in future we might re-submit the or process it in a way that state is not synchronized
    // This check forces the order onto the book, and saves the protocol.
    if !is_liquidating {
        require!(order.get_status() == OrderStatus::PENDING, ErrorCode::OrderAlreadyProcessed);
    }

    require_eq!(u128::from_le_bytes(order.order_id),request_item.order_id,ErrorCode::OrderIdMismatch);

    order.set_status(OrderStatus::OPEN);

    let mut taker_order = *request_item;

    match taker_order.order_side{
        ASK =>{
                match taker_order.order_type {
                    MARKET_ORDER =>{
                        // Need to execute Immediately

                        if taker_order.quantity == 0 {
                            return Err(error!(ErrorCode::InvalidOrderQuantity))
                        }
                        // Loop will traverse until quantity become 0 or there are no item left in the bid orderbook
                        loop{
                            if taker_order.quantity == 0 {
                                break;
                            }

                            let bid_slab_header = Slab::read_header(&bids)?;

                            if bid_slab_header.order_count == 0 {
                                break;
                            }

                            let (max_bid_idx, max_bid) = Slab::find_max(&bids)?;
                            // compute price once
                            let max_bid_price = Slab::get_price_from_key(max_bid.key);

                            // process a single fill between taker_order and max_bid
                            process_fill(bids, event_queue, &mut taker_order, max_bid_idx, max_bid,market)?;

                            // if taker filled, we break
                            if taker_order.quantity == 0 {
                                break;
                            }

                            // otherwise loop to match remaining taker against next best bid
                        }

                        // Check if there is still some quantity left 
                        if taker_order.quantity > 0 {
                            // push that into the slab tree (policy: post leftover as resting ask)
                            Slab::insert( asks, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                        }
                    },
                    LIMIT_ORDER =>{
                        // If It is limit order then we have to check if the price match or not , if the price doesn't match or some quantity is left then push the order in the Ask slab tree
                        let taker_order_price = get_price_from_order_id(taker_order.order_id);

                        loop{

                            if taker_order.quantity == 0 {
                                break;
                            }

                            let bid_slab_header = Slab::read_header(&bids)?;
                            if bid_slab_header.order_count == 0 {
                                // no bids left -> insert resting ask (leftover) and stop
                                Slab::insert(asks, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                                break;
                            }

                            
                            let (max_bid_idx, max_bid) = Slab::find_max(&bids)?;
                            let max_bid_price = Slab::get_price_from_key(max_bid.key);

                            // buy price is less that the ask/sell price , so trade didn't happen , it will just sit in the ask orderbook
                            if max_bid_price < taker_order_price {
                                Slab::insert(asks, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                                break;
                            }else {
                                // price crosses: execute a match
                                process_fill(bids,  event_queue, &mut taker_order, max_bid_idx, max_bid,market)?;

                                // if taker filled, break
                                if taker_order.quantity == 0 {
                                    break;
                                }

                                // else continue (will match against next best bid)
                            }
                        }
                    },
                    _ => {
                        return Err(error!(ErrorCode::InvalidOrderType));
                    }
                }
        }
        BID =>{
            match taker_order.order_type{
                MARKET_ORDER=>{
                    // We are on the Buy side: match against asks (best ask = find_min)
                    if taker_order.quantity == 0 {
                        return Err(error!(ErrorCode::InvalidOrderQuantity))
                    }

                    loop {
                        if taker_order.quantity == 0 { break; }

                        let ask_slab_header = Slab::read_header(&asks)?;
                        if ask_slab_header.order_count == 0 {
                            break;
                        }

                        let (min_ask_idx, min_ask) = Slab::find_min(&asks)?;
                        // process a single fill between taker_order (buy) and min_ask (maker)
                        process_fill(asks,  event_queue, &mut taker_order, min_ask_idx, min_ask,market)?;

                        if taker_order.quantity == 0 { break; }
                    }

                    if taker_order.quantity > 0 {
                        Slab::insert(bids, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                    }
                },
                LIMIT_ORDER=>{
                    // Limit buy: only match if taker_price >= best ask price
                    let taker_order_price = get_price_from_order_id(taker_order.order_id);

                    loop {
                        if taker_order.quantity == 0 { break; }

                        let ask_slab_header = Slab::read_header(&asks)?;
                        if ask_slab_header.order_count == 0 {
                            Slab::insert(bids, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                            break;
                        }

                        let (min_ask_idx, min_ask) = Slab::find_min(&asks)?;
                        let min_ask_price = Slab::get_price_from_key(min_ask.key);

                        if min_ask_price > taker_order_price {
                            // best ask too expensive -> post resting bid
                            Slab::insert(bids, taker_order.order_id, taker_order.user, taker_order.quantity, taker_order.order_id)?;
                            break;
                        } else {
                            process_fill( asks, event_queue, &mut taker_order, min_ask_idx, min_ask,market)?;

                            if taker_order.quantity == 0 { break; }
                        }
                    }
                },
                _ => {
                    return Err(error!(ErrorCode::InvalidOrderType));
                }
            }
        },
        _ => {
            return Err(error!(ErrorCode::InvalidOrderSide));
        }
    }

    Ok(())
}

fn handle_cancel_order(
    request:&RequestItem,
    open_orders_account: &mut RefMut<'_, OpenOrdersAccount>,
    bids: &mut [u8],
    asks: &mut [u8],
    event_queue: &mut RefMut<'_, EventQueueAccount>,
)->Result<()>{

    let order_index = open_orders_account.find_order_by_order_id(request.order_id)?;
    let order = &mut open_orders_account.orders[order_index];

    // what about PENDING order here , if the order is pending means it is in the request queue and will be processed before the cancel order , so we never encounter the PENDING state
    if order.get_status() == OrderStatus::FREE || order.get_status() == OrderStatus::FILLED {
        return Ok(())
    }

    let node:SlabNode;

    let remove_result = match order.get_side() {
        OrderSide::BID =>{
            // We are on the bid side 
            Slab::remove_by_key( bids, request.order_id)
        },
        OrderSide::ASK=>{
            Slab::remove_by_key(asks, request.order_id)
        }
    };

    // For the case where order is OPEN, but is filled completely so it is not in the slab Tree.
    match remove_result{
        Ok(node)=>{
            let cancel_event = CancelEventPod::new(
                node.order_id, 
                node.owner, 
                node.quantity
            );

            let raw_event = cast(cancel_event);

            let item = EventQueueEntry{
                raw:raw_event,
                timestamp:Clock::get()?.unix_timestamp,
            };

            event_queue.push(&item);

            order.set_status(OrderStatus::CANCELLED);

        },
        Err(_)=>{
            msg!("Order not found in the slab, assuming either it is filled or already cancelled ");
        }
    }

    Ok(())
}


pub fn get_price_from_order_id(order_id:u128)->u64{
    (order_id >> 64 ) as u64
}

/// Price a book-priced taker would actually print at. Returns 0 when the
/// order would rest instead of crossing, because a resting quote is not a
/// price observation and must never trip the breaker.
fn book_print_price(order: &RequestItem, bids: &[u8], asks: &[u8]) -> Result<u64> {
    let taker_price = get_price_from_order_id(order.order_id);
    match order.order_side {
        ASK => {
            if Slab::read_header(bids)?.order_count == 0 {
                return Ok(0);
            }
            let (_, best) = Slab::find_max(bids)?;
            let price = Slab::get_price_from_key(best.key);
            Ok(if order.order_type == MARKET_ORDER || price >= taker_price {
                price
            } else {
                0
            })
        }
        BID => {
            if Slab::read_header(asks)?.order_count == 0 {
                return Ok(0);
            }
            let (_, best) = Slab::find_min(asks)?;
            let price = Slab::get_price_from_key(best.key);
            Ok(if order.order_type == MARKET_ORDER || price <= taker_price {
                price
            } else {
                0
            })
        }
        _ => Ok(0),
    }
}
