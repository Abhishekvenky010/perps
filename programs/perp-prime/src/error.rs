use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
    #[msg("Custom error message")]
    CustomError,

    #[msg("Incorrect Vault Mint Mismatch")]
    VaultMintMismatch,

    #[msg("Incorrect Mint Mismatch")]
    MintMismatch,

    #[msg("Addition overflow occurred")]
    AdditionOverflow,

    #[msg("Math Error")]
    MathError,

    #[msg("Queue is Full")]
    QueueIsFull,

    #[msg("Insufficient Margin")]
    InsufficientMargin,

    #[msg("Incorrect Vault")]
    IncorrectVault,

    #[msg("Insufficient Collateral")]
    InsufficientCollateral,

    #[msg("Index is out of bound")]
    IndexOutOfBound,

    #[msg("Unexpected Node Tag")]
    UnexpectedNodeTag,

    #[msg("Duplicate Key")]
    DuplicateKey,

    #[msg("Empty Slab")]
    EmptySlab,

    #[msg("Key didn't match, Index Out of Bound")]
    KeyMisMatch,

    #[msg("Request queue is Empty")]
    RequestQueueEmpty,

    #[msg("Invalid Order Quantity")]
    InvalidOrderQuantity,

    #[msg("Subtraction Underflow")]
    SubtractionUnderFlow,

    #[msg("Account Data too small")]
    AccountDataTooSmall,

    #[msg("Invalid Order Type")]
    InvalidOrderType,

    #[msg("Invalid Order Side")]
    InvalidOrderSide,

    #[msg("Max Order Reached")]
    MaxOrderReached,

    #[msg("Order not found")]
    OrderNotFound,

    #[msg("Invalid Owner Mismatch")]
    InvalidOwner,

    #[msg("order is not cancellable")]
    OrderNotCancelable,

    #[msg("Order Already Processed")]
    OrderAlreadyProcessed,

    #[msg("Order Id Mismatch")]
    OrderIdMismatch,

    #[msg("Invalid Event Type")]
    InvalidEventType,

    #[msg("Multiplication Error")]
    MultiplicationError,

    #[msg("Position is already Liquidating")]
    PositionIsAlreadyLiquidating,

    #[msg("Invalid Price Feed ID")]
    InvalidPriceFeedId,

    #[msg("Price account is not owned by a recognised Pyth oracle program")]
    InvalidOracle,

    #[msg("Account is Locked")]
    AccountIsLocked,

    #[msg("Divison Underflow")]
    DivisonUnderFlow,

    #[msg("User Account Not Found")]
    UserAccountNotFound,

    #[msg("Invalid or non-positive price")]
    InvalidPrice,

    #[msg("Price confidence band is too wide")]
    PriceTooUncertain,

    #[msg("Insufficient margin for the requested size")]
    InvalidLeverage,

    #[msg("Requested leverage exceeds this market's sandbox cap")]
    MaxLeverageExceeded,

    #[msg("Circuit breaker: price moved too far in one step; new exposure paused")]
    CircuitBreakerTripped,

    #[msg("Market is order-book priced: use a limit order and seed liquidity first")]
    OracleRequired,

    #[msg("Position is healthy and cannot be liquidated")]
    PositionHealthy,

    #[msg("Nothing to close")]
    NothingToClose,

    #[msg("Invalid margin configuration")]
    InvalidMarginConfig,

    #[msg("Bad debt: equity exhausted")]
    BadDebt,

    #[msg("Vault does not hold enough tokens to pay this withdrawal")]
    InsufficientVaultLiquidity,

    #[msg("Protocol is paused: new exposure is disabled")]
    ProtocolPaused,

    #[msg("Only the configured admin may perform this action")]
    Unauthorized,

    #[msg("Market is close-only: new exposure is disabled")]
    MarketNotActive,

    #[msg("Order would exceed this market's open-interest cap")]
    MaxOpenInterestExceeded,

    #[msg("Order would exceed the per-trader position cap")]
    MaxPositionExceeded,

    #[msg("Account is not the expected Market layout")]
    InvalidMarketAccount,

    #[msg("Account is not the expected GlobalConfig layout")]
    InvalidConfigAccount,
}


