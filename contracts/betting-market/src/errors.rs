use soroban_sdk::contracterror;

/// Error codes returned by the betting market contract.
///
/// # Mapping to `boxmeout_shared::errors::ContractError`
///
/// The betting market contract keeps its own `MarketError` enum so that the
/// contract's ABI stays stable, but every variant maps deterministically onto
/// the shared `ContractError` strategy used across the workspace. Callers that
/// need a uniform error surface should convert via the mapping below instead
/// of matching on `MarketError` directly:
///
/// | `MarketError` variant      | Shared `ContractError` equivalent        |
/// |----------------------------|------------------------------------------|
/// | `NotInitialized`           | `ContractError::NotInitialized`          |
/// | `AlreadyInitialized`       | `ContractError::AlreadyInitialized`      |
/// | `MarketNotOpen`            | `ContractError::InvalidState`            |
/// | `MarketAlreadyLocked`      | `ContractError::InvalidState`            |
/// | `MarketNotLocked`          | `ContractError::InvalidState`            |
/// | `MarketAlreadyResolved`    | `ContractError::InvalidState`            |
/// | `MarketNotResolved`        | `ContractError::InvalidState`            |
/// | `InvalidBetAmount`         | `ContractError::InvalidInput`            |
/// | `InvalidOutcome`           | `ContractError::InvalidInput`            |
/// | `BetNotOwnedByBettor`      | `ContractError::Unauthorized`            |
/// | `BetAlreadyClaimed`        | `ContractError::InvalidState`            |
/// | `BetNotWinner`             | `ContractError::InvalidState`            |
/// | `BetNotFound`              | `ContractError::NotFound`                |
/// | `EmptyWinningPool`         | `ContractError::InvalidState`            |
/// | `Overflow`                 | `ContractError::Overflow`                |
/// | `Unauthorized`             | `ContractError::Unauthorized`            |
/// | `MarketPaused`             | `ContractError::InvalidState`            |
/// | `OraclePaused`             | `ContractError::InvalidState`            |
/// | `InsufficientConfirmations`| `ContractError::InvalidInput`            |
/// | `InvalidOracleData`        | `ContractError::InvalidInput`            |
/// | `ConversionFailed`         | `ContractError::InvalidInput`            |
///
/// These variants replace the previous `unwrap()`/`expect()` calls in internal
/// helpers (oracle reads, storage decoding, payout math) so that unexpected
/// data surfaces as a structured error code rather than a panic.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MarketError {
    /// The market has not been initialized yet.
    NotInitialized = 1,
    /// The market has already been initialized.
    AlreadyInitialized = 2,
    /// The market is not open for placing bets.
    MarketNotOpen = 3,
    /// The market has already been locked.
    MarketAlreadyLocked = 4,
    /// The market has not been locked yet.
    MarketNotLocked = 5,
    /// The market has already been resolved.
    MarketAlreadyResolved = 6,
    /// The market has not been resolved yet.
    MarketNotResolved = 7,
    /// The provided bet amount is invalid (e.g. zero or negative).
    InvalidBetAmount = 8,
    /// The provided outcome is invalid for this market.
    InvalidOutcome = 9,
    /// The bet does not belong to the provided bettor.
    BetNotOwnedByBettor = 10,
    /// The bet has already been claimed.
    BetAlreadyClaimed = 11,
    /// The bet did not win and cannot be claimed.
    BetNotWinner = 12,
    /// The bet id does not exist.
    BetNotFound = 13,
    /// No winning pool exists to compute payouts from.
    EmptyWinningPool = 14,
    /// Arithmetic overflow occurred during payout computation.
    Overflow = 15,
    /// The caller is not authorized to perform this action.
    Unauthorized = 16,
    /// The market is paused and cannot accept state-changing calls.
    MarketPaused = 17,
    /// The oracle is paused and cannot be queried for resolution data.
    OraclePaused = 18,
    /// The oracle result does not yet have enough confirmations to resolve.
    InsufficientConfirmations = 19,
    /// The data returned by the oracle could not be interpreted.
    InvalidOracleData = 20,
    /// A value could not be converted between representations (e.g. i128/u32).
    ConversionFailed = 21,
}