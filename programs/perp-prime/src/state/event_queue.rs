use std::slice;

use anchor_lang::prelude::*;
use bytemuck::{Pod, Zeroable};

use crate::{QueueHeader, RequestItem, error::ErrorCode};

pub const EVENT_SIZE: usize = 128;
pub const FILL_EVENT: u8 = 0;
pub const CANCEL_EVENT:u8 = 1;
#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable, Debug)]
pub struct AnyEvent {
    pub tag: u8,   // 0 - Fill , 1 - Cancel
    pub padding: [u8; 7],
    // Split data into chunks of 64 or lesfs to satisfy Pod bounds
    pub data_a: [u8; 32],  // 32 bytes
    pub data_b: [u8; 32],  // 32 bytes
    pub data_c: [u8; 32],  // 32 bytes
    pub data_d: [u8; 24],  // 24 bytes
}
const _: () = assert!(std::mem::size_of::<AnyEvent>() == EVENT_SIZE);

#[cfg(feature = "idl-build")]
impl anchor_lang::IdlBuild for AnyEvent {}

#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable, Debug)]
pub struct FillEventPod {
    pub tag: u8,  //  1
    pub _padding1: [u8; 7], // 7  
    pub taker: [u8; 32], // 32
    pub maker: [u8; 32], // 32
    pub maker_order_id: [u64;2], // 16
    pub taker_order_id: [u64;2], // 16
    pub price: u64, // 8
    pub quantity: u64, // 8 
    pub taker_side: u8,     // 0 = Bid, 1 = Ask
    pub _padding2: [u8; 7],  // pads to EVENT_SIZE
}
const _: () = assert!(std::mem::size_of::<FillEventPod>() == EVENT_SIZE);

impl FillEventPod {
    pub fn new(
        maker: Pubkey, 
        maker_order_id: u128, 
        taker_order_id:u128,
        price: u64, 
        quantity: u64, 
        taker: Pubkey, 
        taker_side: u8
    )->Self{
        Self { 
            tag: 0, 
            _padding1: [0;7], 
            taker: bytemuck::cast(taker), 
            maker: bytemuck::cast(maker), 
            // convert u128 to [u64;2]
            maker_order_id: bytemuck::cast(maker_order_id), 
            taker_order_id: bytemuck::cast(taker_order_id),
            price, 
            quantity, 
            taker_side, 
            _padding2: [0;7] 
        }

    }
}

#[repr(C)]
#[derive(Copy, Clone, Pod, Zeroable, Debug)]
pub struct CancelEventPod {
    pub tag:u8,
    pub _padding1: [u8;7],
    pub order_id: [u64;2],
    pub owner: [u8; 32],
    pub quantity: u64,
    pub _padding2: [u8;64], 
}
const _: () = assert!(std::mem::size_of::<CancelEventPod>() == EVENT_SIZE);

impl CancelEventPod {
    pub fn new(
        order_id:u128,
        owner:[u8;32],
        quantity:u64,
    )->Self{
        Self { 
            tag: 1, 
            _padding1: [0;7], 
            order_id: bytemuck::cast(order_id), 
            owner, 
            quantity, 
            _padding2: [0;64] 
        }
    }
}

#[repr(C)]
#[derive(Pod,Zeroable, Clone,Copy, Debug)]
pub struct EventQueueEntry {
    /// Unix timestamp (i64)
    pub timestamp: i64,
    /// The raw event slot bytes (length EVENT_SIZE). Use AnyEvent/FillEventPod/etc. to interpret.
    pub raw: AnyEvent,
}

#[cfg(feature = "idl-build")]
impl anchor_lang::IdlBuild for EventQueueEntry {}

impl Default for EventQueueEntry {
    fn default() -> Self {
        Self {
            timestamp: 0,
            raw: AnyEvent::zeroed(),
        }
    }
}

/// Small helpers to convert between `Pubkey` and `[u8;32]`.
/// Note: cannot implement `From<Pubkey> for [u8; 32]` (or vice versa) due to the orphan rules,
/// so provide local conversion functions instead.
pub fn pubkey_to_array(pk: Pubkey) -> [u8; 32] {
    pk.to_bytes()
}

pub fn array_to_pubkey(bytes: [u8; 32]) -> Pubkey {
    Pubkey::new_from_array(bytes)
}

#[repr(C)]
#[account(zero_copy(unsafe))]
pub struct EventQueueAccount{
    pub header: QueueHeader,
    entries: [EventQueueEntry;0],
}

impl EventQueueAccount{
    fn get_entries(&self)-> &[EventQueueEntry] {
        // We are getting a pointer to self and offsetting it past the header.
        let entries_ptr = unsafe {
            // *const self - raw pointer to the struct 
            // *const u8 - reintrepreting the pointer as the byte pointer
            (self as *const Self as *const u8).add(std::mem::size_of::<QueueHeader>())
        } as *const EventQueueEntry;

        // we use capacity from the header to create a valid slice
        let capacity = self.header.capacity as usize;
        unsafe{
            slice::from_raw_parts(entries_ptr,capacity)
        }
    }

    fn get_entries_mut(&mut self)-> &mut [EventQueueEntry]{
        // get mut ptr for entries 
        let entries_ptr = unsafe {
            (self as *const Self as *const u8).add(std::mem::size_of::<QueueHeader>())
        } as *mut EventQueueEntry;

        let capacity = self.header.capacity as usize;

        unsafe {
            slice::from_raw_parts_mut(entries_ptr, capacity)
        }
    }

    pub fn initialize(&mut self, capacity: u64) {
        self.header.head = 0;
        self.header.count = 0;
        self.header.tail = 0;
        self.header.capacity = capacity;
    }

    pub fn push(&mut self, item: &EventQueueEntry) -> Result<()> {
        require!(self.header.count < self.header.capacity, ErrorCode::QueueIsFull);

        let slot_index = self.header.tail as usize;
        let entries = self.get_entries_mut();
        entries[slot_index] = *item;

        self.header.tail = (self.header.tail + 1) % self.header.capacity;
        self.header.count += 1;
        Ok(())
    }

    /// Remove and return the oldest event (FIFO).
    pub fn pop(&mut self) -> Result<Option<EventQueueEntry>> {
        if self.header.count == 0 {
            return Ok(None);
        }

        let slot_index = self.header.head as usize;
        let item = self.get_entries()[slot_index];

        self.header.head = (self.header.head + 1) % self.header.capacity;
        self.header.count -= 1;
        Ok(Some(item))
    }

    /// Look at the oldest event without removing it.
    pub fn peek(&self) -> Result<Option<EventQueueEntry>> {
        if self.header.count == 0 {
            return Ok(None);
        }

        let slot_index = self.header.head as usize;
        Ok(Some(self.get_entries()[slot_index]))
    }

}