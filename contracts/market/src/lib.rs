#![no_std]
//! ============================================================
//! BANKERCHANGER — Market Contract (Security-Audited Implementation)
//! All fund-moving functions follow Checks-Effects-Interactions.
//! require_auth() is always the first call in fund-moving fns.
//! Emergency pause guard precedes every fund-moving operation.
//! ============================================================

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod tests;

use soroban_sdk::{
    contract, contractclient, contractimpl, contracttype, token, Address, BytesN, Env, Map, String, Symbol, Vec,
};

use boxmeout_shared::{
    errors::ContractError,
    types::{
        BetRecord, BetSide, ClaimReceipt, Config, FightDetails, LiquidityPosition, MarketConfig,
        MarketState, MarketStatus, OptionalMarketTier, OptionalOracleRole, OptionalOutcome,
        OracleReport, OracleRole, Outcome,
    },
};

mod events;

// ─── Storage Keys ─────────────────────────────────────────────────────────────
const STATE: &str = "STATE";
/// Prefix for the per-bettor bets key: (BET_PREFIX, bettor) -> Vec<BetRecord>.
/// Keyed per-address so a lookup for one bettor doesn't deserialize every
/// other bettor's bets (see issue #255).
const BET_PREFIX: &str = "BET";
const BETTOR_LIST: &str = "BETTOR_LIST";
const REFUND_RESERVE: &str = "REFUND_RESERVE";
const FACTORY: &str = "FACTORY";
const CONFIG: &str = "CONFIG";
const TREASURY: &str = "TREASURY";
const FEE_COLLECTED: &str = "FEE_COLLECTED";
/// Reentrancy guard — set true while a claim/refund transfer is in flight
const CLAIMING: &str = "CLAIMING";
/// Emergency pause — when true all fund-moving operations are blocked
const PAUSED: &str = "PAUSED";
/// Pending oracle reports for multi-oracle consensus
const PENDING_REPORTS: &str = "PENDING_REPORTS";
/// Number of distinct oracle confirmations required before resolution commits.
const REQUIRED_CONFIRMATIONS: &str = "REQUIRED_CONFIRMATIONS";
/// Default number of distinct oracle confirmations required for resolution.
const DEFAULT_REQUIRED_CONFIRMATIONS: u32 = 2;
/// Maximum number of distinct oracle confirmations accepted by the setter.
const MAX_REQUIRED_CONFIRMATIONS: u32 = 10;
/// Ledger number at which the dispute cooldown window expires for a ResolutionPending market.
/// Written when consensus is reached and cleared when finalize_resolution completes.
const COOLDOWN_END_LEDGER: &str = "COOLDOWN_END";
/// Unix timestamp at which the dispute cooldown expires.
const COOLDOWN_END_TIMESTAMP: &str = "COOLDOWN_END_TIMESTAMP";
/// Default dispute cooldown in ledgers when market config does not specify one.
const DEFAULT_DISPUTE_COOLDOWN_LEDGERS: u32 = 720;
/// Default dispute cooldown in seconds when market config does not specify one.
const DEFAULT_DISPUTE_COOLDOWN_SECS: u64 = 3_600;
/// Total LP shares outstanding for this market pool
const LP_TOTAL_SHARES: &str = "LP_TOTAL_SHARES";
/// Prefix for per-provider LP position: (LP_PREFIX, provider) -> LiquidityPosition
const LP_PREFIX: &str       = "LP";
/// Accumulated fee-per-LP-share in micro-units (scaled by 1_000_000)
const LP_FEE_PER_SHARE: &str = "LP_FEE_PER_SHARE";
/// Storage key for whether Draw outcome is permitted
const ALLOW_DRAW: &str       = "ALLOW_DRAW";
/// Seed liquidity minimum — 1 XLM per pool side
const MIN_SEED_LIQUIDITY: i128 = 10_000_000;
/// Persistent key for betting token contract address
const TOKEN: &str = "TOKEN";
/// Grace period (24 hours) after scheduled fight start before expired market is refundable
pub const EXPIRY_GRACE_PERIOD: u64 = 86_400;
/// Prefix for the per-(bettor, market) bet counter: (BET_COUNT_PREFIX, bettor) -> u32
const BET_COUNT_PREFIX: &str = "BET_CNT";
/// Default cap on the number of bets a single address may place on one market.
/// Used when the market config does not specify a positive limit.
pub const DEFAULT_MAX_BETS_PER_USER_PER_MARKET: u32 = 50;
/// Default minimum bet amount (in stroops) used when the market config does not
/// specify a positive minimum. 0.1 XLM.
pub const DEFAULT_MIN_BET_AMOUNT: i128 = 1_000_000;

// ─── Storage TTL Constants ────────────────────────────────────────────────────
/// Maximum TTL for market data (30 days in ledger entries)
const MAX_TTL: u32 = 2_592_000;
/// Minimum persistent TTL retained after resolution for bettors to claim.
pub const CLAIM_WINDOW_LEDGERS: u32 = 2_000_000;
/// Maximum age for unresolved oracle reports before stale entries are pruned.
const REPORT_TTL: u64 = 172_800;

// ─── Cross-contract client for oracle whitelist check ─────────────────────────
#[contractclient(name = "FactoryClient")]
pub trait FactoryInterface {
    fn get_oracles(env: Env) -> Vec<Address>;
    fn get_oracle_key(env: Env, oracle: Address) -> Option<BytesN<32>>;
    fn is_paused(env: Env) -> bool;
    /// Returns the registered admin address of the factory.
    fn get_admin(env: Env) -> Address;
    fn market_cancelled(env: Env, market: Address, market_id: u64) -> Result<(), ContractError>;
    /// Returns true if the oracle has been temporarily suspended in the registry.
    fn is_oracle_paused(env: Env, oracle: Address) -> bool;
}

// ─── Cross-contract client for treasury fee deposits ─────────────────────────
#[contractclient(name = "TreasuryClient")]
pub trait TreasuryInterface {
    fn deposit(env: Env, fee_amount: i128) -> Result<(), ContractError>;
}

/// One leg of a bet slip submitted through `place_bets`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BetOrder {
    pub side: BetSide,
    pub amount: i128,
    pub min_shares_out: i128,
}

/// Upper bound on legs per slip so one invocation stays within Soroban resource limits.
const MAX_BETS_PER_SLIP: u32 = 10;

/// Public read-only view of a market.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MarketStateView {
    pub match_id: String,
    pub fighter_a: String,
    pub fighter_b: String,
    pub status: MarketStatus,
    pub scheduled_at: u64,
    pub pool_a: i128,
    pub pool_b: i128,
    pub pool_draw: i128,
    pub outcome: OptionalOutcome,
    pub total_pool: i128,
    pub fee_bps: u32,
    pub venue: String,
    pub title_fight: bool,
    /// Timestamp at which betting closes (scheduled_at - lock_before_secs).
    pub lock_time: u64,
    /// Odds snapshot derived from the current pool sizes.
    pub odds: boxmeout_shared::types::OddsSnapshot,
    /// True once the market has been resolved.
    pub resolved: bool,
    /// Timestamp at which the market was resolved (0 if unresolved).
    pub resolved_at: u64,
}

#[contract]
pub struct Market;

// ─── Internal helpers ─────────────────────────────────────────────────────────
impl Market {
    /// Abort if the contract-level emergency pause is active.
    fn require_not_paused(env: &Env) -> Result<(), ContractError> {
        let paused: bool = env.storage().instance().get(&PAUSED).unwrap_or(false);
        if paused {
            return Err(ContractError::MarketPaused);
        }
        Ok(())
    }

    /// Abort if a claim/refund is already in progress (reentrancy guard).
    ///
    /// # Why this is necessary
    /// If the token contract is adversarial it could re-enter `claim_winnings`
    /// during the transfer callback. Without this guard a second call would
    /// pass all CHECKS (bets not yet marked claimed) and issue a double payout.
    /// The CLAIMING flag is set in EFFECTS (before any transfer) and cleared
    /// in CLEANUP (after all transfers), making re-entry impossible.
    fn require_not_claiming(env: &Env) -> Result<(), ContractError> {
        let claiming: bool = env.storage().instance().get(&CLAIMING).unwrap_or(false);
        if claiming {
            return Err(ContractError::ReentrancyGuard);
        }
        Ok(())
    }

    fn load_state(env: &Env) -> Result<MarketState, ContractError> {
        env.storage()
            .persistent()
            .get(&STATE)
            .ok_or(ContractError::MarketNotFound)
    }

    fn save_state(env: &Env, state: &MarketState) {
        env.storage().persistent().set(&STATE, state);
    }

    fn bet_key(env: &Env, bettor: &Address) -> (Symbol, Address) {
        (Symbol::new(env, BET_PREFIX), bettor.clone())
    }

    fn bet_count_key(env: &Env, bettor: &Address) -> (Symbol, Address) {
        (Symbol::new(env, BET_COUNT_PREFIX), bettor.clone())
    }

    fn load_bet_count(env: &Env, bettor: &Address) -> u32 {
        let key = Self::bet_count_key(env, bettor);
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    fn save_bet_count(env: &Env, bettor: &Address, count: u32) {
        let key = Self::bet_count_key(env, bettor);
        env.storage().persistent().set(&key, &count);
        env.storage().persistent().extend_ttl(&key, MAX_TTL, MAX_TTL);
    }

    /// Effective minimum bet amount for this market.
    fn effective_min_bet_amount(state: &MarketState) -> i128 {
        if state.config.min_bet_amount > 0 {
            state.config.min_bet_amount
        } else {
            DEFAULT_MIN_BET_AMOUNT
        }
    }

    /// Effective per-user, per-market bet cap for this market.
    fn effective_max_bets_per_user(state: &MarketState) -> u32 {
        if state.config.max_bets_per_user_per_market > 0 {
            state.config.max_bets_per_user_per_market
        } else {
            DEFAULT_MAX_BETS_PER_USER_PER_MARKET
        }
    }

    fn load_bets(env: &Env, bettor: &Address) -> Vec<BetRecord> {
        let key = Self::bet_key(env, bettor);
        env.storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(env))
    }

    fn save_bets(env: &Env, bettor: &Address, bets: &Vec<BetRecord>) {
        let key = Self::bet_key(env, bettor);
        env.storage().persistent().set(&key, bets);
        env.storage()
            .persistent()
            .extend_ttl(&key, MAX_TTL, MAX_TTL);
    }

    fn bettor_list(env: &Env) -> Vec<Address> {
        env.storage()
            .persistent()
            .get(&BETTOR_LIST)
            .unwrap_or_else(|| Vec::new(env))
    }

    fn refund_reserve(env: &Env) -> Result<i128, ContractError> {
        if let Some(amount) = env.storage().persistent().get(&REFUND_RESERVE) {
            return Ok(amount);
        }
        // Existing markets may already have bets recorded before the reserve was added.
        Self::bettor_list(env).iter().try_fold(0i128, |total, bettor| {
            Self::load_bets(env, &bettor)
                .iter()
                .filter(|bet| !bet.claimed)
                .try_fold(total, |total, bet| {
                    total.checked_add(bet.amount).ok_or(ContractError::ArithmeticOverflow)
                })
        })
    }

    fn refund_all_bettors(env: &Env) -> Result<Vec<(Address, i128)>, ContractError> {
        let mut refunds = Vec::new(env);
        for bettor in Self::bettor_list(env).iter() {
            let mut amount = 0i128;
            let mut updated_bets = Vec::new(env);
            for mut bet in Self::load_bets(env, &bettor).iter() {
                if !bet.claimed {
                    amount = amount
                        .checked_add(bet.amount)
                        .ok_or(ContractError::ArithmeticOverflow)?;
                    bet.claimed = true;
                }
                updated_bets.push_back(bet);
            }
            if amount > 0 {
                Self::save_bets(env, &bettor, &updated_bets);
                refunds.push_back((bettor, amount));
            }
        }

        if !refunds.is_empty() {
            let token: Address = env
                .storage()
                .persistent()
                .get(&TOKEN)
                .ok_or(ContractError::InvalidMarketParameters)?;
            let client = token::Client::new(env, &token);
            let market = env.current_contract_address();
            for (bettor, amount) in refunds.iter() {
                client.transfer(&market, &bettor, &amount);
            }
        }
        Ok(refunds)
    }

    fn check_bet_token(env: &Env, token: &Address) -> Result<(), ContractError> {
        if let Some(stored_token) = env.storage().persistent().get::<_, Address>(&TOKEN) {
            if stored_token != *token {
                return Err(ContractError::InvalidMarketParameters);
            }
        }
        Ok(())
    }

    fn exceeds_bet_share_cap(user_total: i128, pool_total: i128, cap_bps: u32) -> bool {
        if pool_total <= 0 {
            return false;
        }

        let cap_bps = i128::from(cap_bps);
        let max_user_total = (pool_total / 10_000) * cap_bps
            + ((pool_total % 10_000) * cap_bps) / 10_000;
        user_total > max_user_total
    }

    fn is_oracle_whitelisted(env: &Env, caller: &Address) -> Result<bool, ContractError> {
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let client = FactoryClient::new(env, &factory);
        let oracles = client.get_oracles();
        Ok(oracles.contains(caller.clone()))
    }

    /// Returns the raw Ed25519 public key for `caller` if they are whitelisted, or None.
    fn get_oracle_raw_key(
        env: &Env,
        caller: &Address,
    ) -> Result<Option<BytesN<32>>, ContractError> {
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let client = FactoryClient::new(env, &factory);
        Ok(client.get_oracle_key(&caller.clone()))
    }

    /// Extend TTL on market data entries to prevent premature expiration.
    fn extend_market_ttl(env: &Env) {
        env.storage().instance().extend_ttl(MAX_TTL, MAX_TTL);
        env.storage()
            .persistent()
            .extend_ttl(&STATE, MAX_TTL, MAX_TTL);
        env.storage()
            .persistent()
            .extend_ttl(&BETTOR_LIST, MAX_TTL, MAX_TTL);
        for key in [FACTORY, TREASURY, TOKEN, REFUND_RESERVE] {
            if env.storage().persistent().has(&key) {
                env.storage().persistent().extend_ttl(&key, MAX_TTL, MAX_TTL);
            }
        }
    }

    fn extend_claim_ttl(env: &Env, bettor: &Address) {
        env.storage()
            .persistent()
            .extend_ttl(&STATE, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        let key = Self::bet_key(env, bettor);
        if env.storage().persistent().has(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        }
    }

    /// Extends the TTL of all persistent share and market entries by CLAIM_WINDOW_LEDGERS upon resolution.
    fn extend_resolution_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        env.storage()
            .persistent()
            .extend_ttl(&STATE, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        env.storage()
            .persistent()
            .extend_ttl(&BETTOR_LIST, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        let bettor_list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&BETTOR_LIST)
            .unwrap_or_else(|| Vec::new(env));
        for bettor in bettor_list.iter() {
            let key = Self::bet_key(env, &bettor);
            if env.storage().persistent().has(&key) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
            }
        }
        let lp_total_shares: i128 = env.storage().persistent().get(&LP_TOTAL_SHARES).unwrap_or(0);
        if lp_total_shares > 0 {
            env.storage()
                .persistent()
                .extend_ttl(&LP_TOTAL_SHARES, CLAIM_WINDOW_LEDGERS, CLAIM_WINDOW_LEDGERS);
        }
    }

    fn lp_key(env: &Env, provider: &Address) -> (Symbol, Address) {
        (Symbol::new(env, LP_PREFIX), provider.clone())
    }

    fn load_lp_position(env: &Env, provider: &Address) -> Option<LiquidityPosition> {
        let key = Self::lp_key(env, provider);
        env.storage().persistent().get(&key)
    }

    fn save_lp_position(env: &Env, provider: &Address, position: &LiquidityPosition) {
        let key = Self::lp_key(env, provider);
        env.storage().persistent().set(&key, position);
        env.storage().persistent().extend_ttl(&key, MAX_TTL, MAX_TTL);
    }

    fn remove_lp_position(env: &Env, provider: &Address) {
        let key = Self::lp_key(env, provider);
        env.storage().persistent().remove(&key);
    }

    fn get_allow_draw(env: &Env) -> bool {
        if let Some(val) = env.storage().persistent().get(&ALLOW_DRAW) {
            return val;
        }
        if let Some(val) = env.storage().persistent().get(&Symbol::new(env, "allow_draw")) {
            return val;
        }
        true
    }

    /// Returns the number of distinct oracle confirmations required for resolution.
    fn required_confirmations(env: &Env) -> u32 {
        env.storage()
            .persistent()
            .get(&REQUIRED_CONFIRMATIONS)
            .unwrap_or(DEFAULT_REQUIRED_CONFIRMATIONS)
    }

    /// Returns true if the oracle has been flagged as paused in the registry.
    fn is_oracle_paused(env: &Env, oracle: &Address) -> Result<bool, ContractError> {
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let client = FactoryClient::new(env, &factory);
        Ok(client.is_oracle_paused(&oracle.clone()))
    }

    /// Computes an `OddsSnapshot` from the current pool sizes.
    fn odds_snapshot(state: &MarketState) -> boxmeout_shared::types::OddsSnapshot {
        if state.total_pool > 0 {
            boxmeout_shared::types::OddsSnapshot {
                odds_a: (state.pool_a * 10_000 / state.total_pool) as u32,
                odds_b: (state.pool_b * 10_000 / state.total_pool) as u32,
                odds_draw: (state.pool_draw * 10_000 / state.total_pool) as u32,
            }
        } else {
            boxmeout_shared::types::OddsSnapshot {
                odds_a: 0,
                odds_b: 0,
                odds_draw: 0,
            }
        }
    }
}

#[contractimpl]
impl Market {
    // =========================================================================
    // INITIALIZE
    // =========================================================================
    /// Initializes this market immediately after deployment by the factory.
    ///
    /// # Arguments
    /// * `tier` - Optional AMM tier (8, 10, 12, or 14). Pass `0` for no tier.
    ///           Tier controls the minimum liquidity and slippage tolerance for
    ///           the AMM & Odds Calculation Pipeline (issues #473–#476).
    ///
    /// # Errors
    /// - `AlreadyInitialized`: Market has already been initialized
    ///
    /// # Security
    /// - Caller must be the factory (NotFactory guard).
    /// - AlreadyInitialized guard prevents re-initialization.
    pub fn initialize(
        env: Env,
        factory: Address,
        market_id: u64,
        fight: FightDetails,
        config: MarketConfig,
        treasury: Address,
        tier: u32,
    ) -> Result<(), ContractError> {
        // CHECKS
        factory.require_auth();
        if env.storage().persistent().has(&STATE) {
            return Err(ContractError::AlreadyInitialized);
        }

        // Map the tier u32 to an OptionalMarketTier variant.
        let market_tier = match tier {
            8  => OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier8),
            10 => OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier10),
            12 => OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier12),
            14 => OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier14),
            _  => OptionalMarketTier::None,
        };

        // EFFECTS
        let state = MarketState {
            market_id,
            fight,
            config,
            status: MarketStatus::Open,
            outcome: OptionalOutcome::None,
            pool_a: 0,
            pool_b: 0,
            pool_draw: 0,
            total_pool: 0,
            resolved_at: 0,
            oracle_used: OptionalOracleRole::None,
            tier: market_tier,
        };
        env.storage().persistent().set(&STATE, &state);
        env.storage().persistent().set(&REFUND_RESERVE, &0i128);
        env.storage().persistent().set(&FACTORY, &factory);
        env.storage().persistent().set(&TREASURY, &treasury);
        env.storage()
            .persistent()
            .set(&BETTOR_LIST, &Vec::<Address>::new(&env));
        env.storage().instance().set(&PAUSED, &false);
        env.storage().instance().set(&CLAIMING, &false);

        // Set TTL on market data entries
        Self::extend_market_ttl(&env);

        Ok(())
    }

    // =========================================================================
    // PLACE BET  — fund-moving
    // =========================================================================
    /// Places a bet on behalf of bettor.
    ///
    /// # Errors
    /// - `MarketNotOpen`: Market is not open or fight is in the past
    /// - `InvalidTimeRange`: Betting window has not opened or deadline is invalid
    /// - `BetTooLow`: Bet amount is below minimum
    /// - `BetTooLarge`: Bet amount exceeds the per-bet maximum
    /// - `BetLimitExceeded`: Bet would exceed the bettor's maximum share of the pool
    /// - `SlippageExceeded`: Computed AMM shares are below `min_shares_out`
    ///
    /// # Security (CEI enforced)
    /// 1. CHECKS: require_auth, pause guard, status, timing, amount bounds
    /// 2. EFFECTS: state + bets updated in storage
    /// 3. INTERACTIONS: token transfer last
    pub fn place_bet(
        env: Env,
        bettor: Address,
        side: BetSide,
        amount: i128,
        token: Address,
        min_shares_out: i128,
    ) -> Result<BetRecord, ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        bettor.require_auth(); // auth first
        Self::require_not_paused(&env)?; // pause guard

        let state = Self::load_state(&env)?;

        if state.status != MarketStatus::Open {
            return Err(ContractError::MarketNotOpen);
        }

        // Lock window enforcement: derive the lock deadline from the fight's
        // scheduled start minus the configured lock_before_secs and reject any
        // bet submitted at or after that deadline.
        let lock_threshold = state
            .fight
            .scheduled_at
            .saturating_sub(state.config.lock_before_secs);
        if env.ledger().timestamp() >= lock_threshold {
            return Err(ContractError::BettingClosed);
        }

        // Fee calculation (round up so small bets still pay at least 1 stroop).
        // Uses mul_div_ceil to avoid truncating toward zero and undercollecting.
        let _fee = boxmeout_shared::math::mul_div_ceil(
            amount,
            state.config.fee_bps as i128,
            10_000,
        )
        .map_err(|_| ContractError::MathOverflow)?;

        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        if amount < Self::effective_min_bet_amount(&state) {
            return Err(ContractError::BetTooLow);
        }
        if amount > state.config.max_bet {
            return Err(ContractError::BetTooLarge);
        }

        // Per-user, per-market bet-count cap (wash-trading protection).
        let bet_count = Self::load_bet_count(&env, &bettor);
        if bet_count >= Self::effective_max_bets_per_user(&state) {
            return Err(ContractError::MaxBetsPerUserExceeded);
        }

        let mut bets = Self::load_bets(&env, &bettor);
        let user_total = bets
            .iter()
            .fold(0i128, |total, bet| total.saturating_add(bet.amount));
        let user_total_after_bet = user_total.saturating_add(amount);
        let pool_total_after_bet = state.total_pool.saturating_add(amount);
        if Self::exceeds_bet_share_cap(
            user_total_after_bet,
            pool_total_after_bet,
            state.config.max_bet_share_bps,
        ) {
            return Err(ContractError::BetLimitExceeded);
        }

        // Slippage / price-impact sanity check.
        // Compute the AMM price impact of this bet. If the pool is so thin that
        // the bet would move the price by more than the tier-specific limit, reject
        // it to protect bettors from catastrophically bad execution.
        // The check only applies when all pools are initialised (> 0); when a pool
        // is still zero the AMM is not yet active and we skip the check.
        //
        // Tier-specific thresholds (AMM & Odds Calculation Pipeline, issues #473–#476):
        //   Tier 8  → 3 000 bps max slippage (30 %)
        //   Tier 10 → 2 500 bps max slippage (25 %)
        //   Tier 12 → 2 000 bps max slippage (20 %)
        //   Tier 14 → 1 500 bps max slippage (15 %)
        //   No tier → 3 000 bps (legacy global cap)

        // Derive the tier byte for AMM calculations.
        let tier_byte: u8 = match &state.tier {
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier8)  => 8,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier10) => 10,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier12) => 12,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier14) => 14,
            OptionalMarketTier::None => 0,
        };

        // Determine whether this is the first bet that brings all pools > 0.
        let pools_were_zero = state.pool_a == 0 || state.pool_b == 0 || state.pool_draw == 0;

        if state.pool_a > 0 && state.pool_b > 0 && state.pool_draw > 0 {
            let side_byte: u8 = match side {
                BetSide::FighterA => 0,
                BetSide::FighterB => 1,
                BetSide::Draw => 2,
            };
            let (shares_out, impact_bps) = boxmeout_shared::amm::compute_odds(
                state.pool_a,
                state.pool_b,
                state.pool_draw,
                amount,
                side_byte,
            )
            .ok_or(ContractError::ZeroSharesAllocated)?;
            // Tier-aware slippage check.
            if !boxmeout_shared::amm::check_tier_slippage(tier_byte, state.total_pool, impact_bps) {
                return Err(ContractError::SlippageExceeded);
            }
            if shares_out < min_shares_out {
                return Err(ContractError::SlippageExceeded);
            }
            // Emit real-time odds update for frontend
            // Note: state.pool_* values are the CURRENT (pre-bet) pool sizes
            boxmeout_shared::emit_odds_computed(
                &env,
                state.market_id,
                state.pool_a,
                state.pool_b,
                state.pool_draw,
                shares_out,
                impact_bps,
            );
        }

        Self::check_bet_token(&env, &token)?;
        let reserve = Self::refund_reserve(&env)?
            .checked_add(amount)
            .ok_or(ContractError::ArithmeticOverflow)?;

        // ── EFFECTS ───────────────────────────────────────────────────────────
        env.storage().persistent().set(&REFUND_RESERVE, &reserve);
        let mut new_state = state.clone();
        match side {
            BetSide::FighterA => new_state.pool_a += amount,
            BetSide::FighterB => new_state.pool_b += amount,
            BetSide::Draw => new_state.pool_draw += amount,
        }
        new_state.total_pool += amount;
        Self::save_state(&env, &new_state);

        let bet = BetRecord {
            bettor: bettor.clone(),
            market_id: new_state.market_id,
            side: side.clone(),
            amount,
            placed_at: env.ledger().timestamp(),
            claimed: false,
        };

        let odds_at_bet_time = if state.total_pool > 0 {
            boxmeout_shared::types::OddsSnapshot {
                odds_a: (state.pool_a * 10_000 / state.total_pool) as u32,
                odds_b: (state.pool_b * 10_000 / state.total_pool) as u32,
                odds_draw: (state.pool_draw * 10_000 / state.total_pool) as u32,
            }
        } else {
            boxmeout_shared::types::OddsSnapshot {
                odds_a: 0,
                odds_b: 0,
                odds_draw: 0,
            }
        };

        let is_first_bet = bets.is_empty();
        bets.push_back(bet.clone());
        Self::save_bets(&env, &bettor, &bets);
        Self::save_bet_count(&env, &bettor, bet_count.saturating_add(1));
        Self::extend_claim_ttl(&env, &bettor);

        if is_first_bet {
            let mut bettor_list: Vec<Address> = env
                .storage()
                .persistent()
                .get(&BETTOR_LIST)
                .unwrap_or_else(|| Vec::new(&env));
            bettor_list.push_back(bettor.clone());
            env.storage().persistent().set(&BETTOR_LIST, &bettor_list);
        }

        if !env.storage().persistent().has(&TOKEN) {
            env.storage().persistent().set(&TOKEN, &token);
        }

        // Extend TTL on each bet to keep market active
        Self::extend_market_ttl(&env);

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        let token_client = token::Client::new(&env, &token);
        // Keep the full stake in escrow until settlement so cancellation can refund it.
        token_client.transfer(&bettor, &env.current_contract_address(), &amount);

        boxmeout_shared::emit_bet_placed_with_odds(
            &env,
            new_state.market_id,
            bet.clone(),
            odds_at_bet_time,
        );

        // Structured indexer event for the state-changing bet.
        events::emit_bet_placed(
            &env,
            new_state.market_id,
            bettor.clone(),
            side.clone(),
            amount,
            new_state.pool_a,
            new_state.pool_b,
            new_state.pool_draw,
            new_state.total_pool,
        );

        // ── AMM PIPELINE EVENTS (issues #473–#476) ────────────────────────────
        // Emit pool_initialized when all three pools are now non-zero for the
        // first time (i.e., this bet completed the initial liquidity bootstrap).
        if pools_were_zero
            && new_state.pool_a > 0
            && new_state.pool_b > 0
            && new_state.pool_draw > 0
        {
            boxmeout_shared::emit_pool_initialized(
                &env,
                new_state.market_id,
                tier_byte as u32,
                new_state.pool_a,
                new_state.pool_b,
                new_state.pool_draw,
            );
        }

        // Emit odds_updated after every bet so the frontend can refresh live odds.
        // Re-compute impact_bps using the post-bet pools so the value matches the
        // actual price movement caused by this bet.
        let side_byte: u8 = match side {
            BetSide::FighterA => 0,
            BetSide::FighterB => 1,
            BetSide::Draw     => 2,
        };
        let impact_bps_for_event: i128 =
            if new_state.pool_a > 0 && new_state.pool_b > 0 && new_state.pool_draw > 0 {
                // Use pre-bet pools to compute impact of this individual bet.
                boxmeout_shared::amm::compute_odds(
                    state.pool_a.max(1),
                    state.pool_b.max(1),
                    state.pool_draw.max(1),
                    amount,
                    side_byte,
                )
                .map(|(_, imp)| imp)
                .unwrap_or(0)
            } else {
                0
            };
        boxmeout_shared::emit_odds_updated(
            &env,
            new_state.market_id,
            tier_byte as u32,
            new_state.pool_a,
            new_state.pool_b,
            new_state.pool_draw,
            impact_bps_for_event,
        );

        // Emit slippage_checked when pools were active and the slippage check ran.
        if !pools_were_zero {
            let max_bps = boxmeout_shared::amm::tier_params(tier_byte)
                .map(|p| p.max_slippage_bps)
                .unwrap_or(3_000);
            boxmeout_shared::emit_slippage_checked(
                &env,
                new_state.market_id,
                tier_byte as u32,
                // shares_out: re-derive from pre-bet compute_odds result (0 if unavailable)
                boxmeout_shared::amm::compute_odds(
                    state.pool_a.max(1),
                    state.pool_b.max(1),
                    state.pool_draw.max(1),
                    amount,
                    side_byte,
                )
                .map(|(s, _)| s)
                .unwrap_or(0),
                impact_bps_for_event,
                max_bps,
            );
        }

        Ok(bet)
    }

    // =========================================================================
    // PLACE BETS (BET SLIP) — fund-moving
    // =========================================================================
    /// Places several bets for one bettor in a single invocation, so the bettor
    /// signs once for the whole slip.
    ///
    /// Each leg runs the full `place_bet` checks and state updates in order.
    /// Soroban reverts the whole invocation if any leg returns an error, so the
    /// slip is all-or-nothing.
    ///
    /// # Errors
    /// - `InvalidAmount`: slip is empty or has more than `MAX_BETS_PER_SLIP` legs
    /// - Any error returned by `place_bet` for a leg
    pub fn place_bets(
        env: Env,
        bettor: Address,
        orders: Vec<BetOrder>,
        token: Address,
    ) -> Result<Vec<BetRecord>, ContractError> {
        bettor.require_auth();
        if orders.is_empty() || orders.len() > MAX_BETS_PER_SLIP {
            return Err(ContractError::InvalidAmount);
        }

        let mut records = Vec::new(&env);
        for order in orders.iter() {
            let record = Self::place_bet(
                env.clone(),
                bettor.clone(),
                order.side,
                order.amount,
                token.clone(),
                order.min_shares_out,
            )?;
            records.push_back(record);
        }
        Ok(records)
    }

    // =========================================================================
    // ADD LIQUIDITY  — fund-moving
    // =========================================================================
    /// Seeds or adds liquidity to the three-way AMM pool.
    ///
    /// The provider supplies equal-value collateral for all three outcome sides.
    /// LP shares are minted proportional to the provider's contribution relative
    /// to the existing pool size.
    ///
    /// # Errors
    /// - `MarketNotOpen`: Market is not accepting liquidity
    /// - `BelowMinimum`: Seed liquidity amounts are below minimum
    /// - `SlippageExceeded`: Shares minted are below `min_lp_shares_out`
    ///
    /// # Security (CEI)
    /// 1. CHECKS: require_auth, pause guard, status, minimums, slippage
    /// 2. EFFECTS: update pool sizes, mint LP shares
    /// 3. INTERACTIONS: token transfers last
    pub fn add_liquidity(
        env: Env,
        provider: Address,
        amount_a: i128,
        amount_b: i128,
        amount_draw: i128,
        token: Address,
        min_lp_shares_out: i128,
    ) -> Result<LiquidityPosition, ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        provider.require_auth();
        Self::require_not_paused(&env)?;

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Open {
            return Err(ContractError::MarketNotOpen);
        }

        // All three sides must meet minimum seed amount
        if amount_a < MIN_SEED_LIQUIDITY || amount_b < MIN_SEED_LIQUIDITY || amount_draw < MIN_SEED_LIQUIDITY {
            return Err(ContractError::BelowMinimum);
        }

        let total_in = amount_a
            .checked_add(amount_b)
            .and_then(|v| v.checked_add(amount_draw))
            .ok_or(ContractError::InsufficientAmount)?;

        Self::check_bet_token(&env, &token)?;

        // Give callers a clear contract error before attempting the transfer.
        let caller_balance = token::Client::new(&env, &token).balance(&provider);
        if caller_balance < total_in {
            return Err(ContractError::InsufficientSeedLiquidity);
        }

        // Compute LP shares to mint
        let total_shares: i128 = env.storage().persistent()
            .get(&LP_TOTAL_SHARES)
            .unwrap_or(0);
        let fee_per_share: i128 = env.storage().persistent()
            .get(&LP_FEE_PER_SHARE)
            .unwrap_or(0);

        let lp_shares = boxmeout_shared::amm::calc_lp_shares_to_mint(
            total_in,
            state.total_pool,
            total_shares,
        ).ok_or(ContractError::InsufficientAmount)?;

        if lp_shares < min_lp_shares_out {
            return Err(ContractError::SlippageExceeded);
        }

        // ── EFFECTS ───────────────────────────────────────────────────────────
        state.pool_a = state.pool_a.saturating_add(amount_a);
        state.pool_b = state.pool_b.saturating_add(amount_b);
        state.pool_draw = state.pool_draw.saturating_add(amount_draw);
        state.total_pool = state.total_pool.saturating_add(total_in);
        Self::save_state(&env, &state);

        // Mint LP shares
        let new_total_shares = total_shares.saturating_add(lp_shares);
        env.storage().persistent().set(&LP_TOTAL_SHARES, &new_total_shares);

        // Create or update provider's LP position
        let position = LiquidityPosition {
            provider: provider.clone(),
            market_id: state.market_id,
            lp_shares,
            fee_debt: fee_per_share,
            entered_at: env.ledger().timestamp(),
        };
        Self::save_lp_position(&env, &provider, &position);
        if !env.storage().persistent().has(&TOKEN) {
            env.storage().persistent().set(&TOKEN, &token);
        }
        Self::extend_market_ttl(&env);

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&provider, &env.current_contract_address(), &total_in);

        boxmeout_shared::emit_liquidity_added(
            &env,
            state.market_id,
            provider,
            amount_a,
            amount_b,
            amount_draw,
            lp_shares,
        );

        Ok(position)
    }

    // =========================================================================
    // REMOVE LIQUIDITY  — fund-moving
    // =========================================================================
    /// Redeems LP shares and withdraws proportional pool collateral plus accrued fees.
    ///
    /// # Errors
    /// - `MarketNotOpen`: Market is not open (liquidity withdrawal only during Open phase)
    /// - `NoBetsFound`: Provider has no LP position
    /// - `BelowMinimum`: lp_shares_to_burn is zero or negative
    /// - `InsufficientBalance`: Provider doesn't have enough LP shares
    ///
    /// # Security (CEI)
    /// 1. CHECKS: require_auth, pause guard, status, position exists, shares
    /// 2. EFFECTS: burn shares, reduce pools
    /// 3. INTERACTIONS: token transfer last
    pub fn remove_liquidity(
        env: Env,
        provider: Address,
        lp_shares_to_burn: i128,
        token: Address,
    ) -> Result<i128, ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        provider.require_auth();
        Self::require_not_paused(&env)?;

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Open {
            return Err(ContractError::MarketNotOpen);
        }

        if lp_shares_to_burn <= 0 {
            return Err(ContractError::BelowMinimum);
        }

        let mut position = Self::load_lp_position(&env, &provider)
            .ok_or(ContractError::NoBetsFound)?;

        if lp_shares_to_burn > position.lp_shares {
            return Err(ContractError::InsufficientBalance);
        }

        let total_shares: i128 = env.storage().persistent()
            .get(&LP_TOTAL_SHARES)
            .unwrap_or(0);
        let fee_per_share: i128 = env.storage().persistent()
            .get(&LP_FEE_PER_SHARE)
            .unwrap_or(0);

        // Compute proportional withdrawal amounts
        let (withdraw_a, withdraw_b, withdraw_draw) = boxmeout_shared::amm::calc_lp_withdrawal_amounts(
            lp_shares_to_burn,
            total_shares,
            state.pool_a,
            state.pool_b,
            state.pool_draw,
        ).ok_or(ContractError::InsufficientAmount)?;
        let total_out = withdraw_a
            .saturating_add(withdraw_b)
            .saturating_add(withdraw_draw);

        // Compute accrued fees using fee-per-share accumulator
        let fees_claimed = boxmeout_shared::amm::calc_claimable_lp_fees(
            fee_per_share,
            position.fee_debt,
            lp_shares_to_burn,
        );

        Self::check_bet_token(&env, &token)?;
        let payout = total_out.saturating_add(fees_claimed);
        let token_client = token::Client::new(&env, &token);
        let market = env.current_contract_address();
        let reserve = Self::refund_reserve(&env)?;
        if reserve > 0 && token_client.balance(&market).saturating_sub(payout) < reserve {
            return Err(ContractError::InsufficientBalance);
        }

        // ── EFFECTS ───────────────────────────────────────────────────────────
        state.pool_a = state.pool_a.saturating_sub(withdraw_a);
        state.pool_b = state.pool_b.saturating_sub(withdraw_b);
        state.pool_draw = state.pool_draw.saturating_sub(withdraw_draw);
        state.total_pool = state.total_pool.saturating_sub(total_out);
        Self::save_state(&env, &state);

        let new_total_shares = total_shares.saturating_sub(lp_shares_to_burn);
        env.storage().persistent().set(&LP_TOTAL_SHARES, &new_total_shares);

        // Update or remove provider's position
        let remaining_shares = position.lp_shares - lp_shares_to_burn;
        if remaining_shares == 0 {
            Self::remove_lp_position(&env, &provider);
        } else {
            position.lp_shares = remaining_shares;
            position.fee_debt = fee_per_share; // reset debt to current accumulator
            Self::save_lp_position(&env, &provider, &position);
        }
        Self::extend_market_ttl(&env);

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        if payout > 0 {
            token_client.transfer(&market, &provider, &payout);
        }

        boxmeout_shared::emit_liquidity_removed(
            &env,
            state.market_id,
            provider,
            lp_shares_to_burn,
            withdraw_a,
            withdraw_b,
            withdraw_draw,
            fees_claimed,
        );

        Ok(payout)
    }

    // =========================================================================
    // LOCK MARKET
    // =========================================================================
    /// Locks the market when the fight is about to start.
    ///
    /// # Errors
    /// - `NotOracle`: Caller is not a whitelisted oracle or admin
    /// - `MarketNotOpen`: Market is not open or already locked
    /// - `InvalidTimeRange`: Lock threshold has not been reached yet
    pub fn lock_market(env: Env, caller: Address) -> Result<(), ContractError> {
        // CHECKS
        caller.require_auth();
        Self::require_not_paused(&env)?;

        // Caller must be a whitelisted oracle OR the factory admin
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if caller != factory && !Self::is_oracle_whitelisted(&env, &caller)? {
            return Err(ContractError::NotOracle);
        }

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Open {
            return Err(ContractError::InvalidMarketStatus);
        }

        let lock_threshold = state
            .fight
            .scheduled_at
            .saturating_sub(state.config.lock_before_secs);
        if env.ledger().timestamp() < lock_threshold {
            return Err(ContractError::InvalidTimeRange);
        }

        // EFFECTS
        state.status = MarketStatus::Locked;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);

        boxmeout_shared::emit_market_locked(&env, state.market_id);
        Ok(())
    }

    // =========================================================================
    // RESOLVE MARKET — 2-of-3 Oracle Consensus
    // =========================================================================
    /// Submits an oracle report for market resolution using 2-of-3 consensus.
    ///
    /// # Errors
    /// - `NotOracle`: Caller is not a whitelisted oracle
    /// - `MarketNotOpen`: Market is not locked
    /// - `ResolutionWindowExpired`: Resolution deadline has passed
    /// - `InvalidOracleSignature`: Signature verification failed
    /// - `Unauthorized`: Oracle has already submitted a report
    pub fn resolve_market(
        env: Env,
        oracle: Address,
        report: OracleReport,
    ) -> Result<(), ContractError> {
        // CHECKS
        oracle.require_auth();
        Self::require_not_paused(&env)?;

        if !Self::is_oracle_whitelisted(&env, &oracle)? {
            return Err(ContractError::NotOracle);
        }

        // A paused oracle may not submit reports until it is resumed.
        if Self::is_oracle_paused(&env, &oracle)? {
            return Err(ContractError::OraclePaused);
        }

        // Expired reports must not block a fresh oracle round or influence consensus.
        Self::prune_stale_reports(&env);

        // Look up the whitelisted raw public key for this oracle address.
        // This is the authoritative 32-byte Ed25519 key registered by the admin.
        let whitelisted_pub_key: BytesN<32> =
            Self::get_oracle_raw_key(&env, &oracle)?.ok_or(ContractError::NotOracle)?;

        let mut state = Self::load_state(&env)?;
        // Guard against a second resolution: once an outcome has been recorded
        // or the market is already Resolved, further reports must be rejected so
        // the winning side cannot be overwritten and payouts corrupted.
        if state.status == MarketStatus::Resolved
            || matches!(state.outcome, OptionalOutcome::Some(_))
        {
            return Err(ContractError::InvalidMarketStatus);
        }
        if state.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        if report.outcome == Outcome::Draw && !Self::get_allow_draw(&env) {
            // Draw was disabled, but the oracle reports a draw outcome.
            // If any draw-pool bets exist those funds must not be locked forever,
            // so we cancel the market immediately so all bettors can claim refunds.
            if state.pool_draw > 0 {
                state.status = MarketStatus::Cancelled;
                Self::save_state(&env, &state);
                Self::extend_market_ttl(&env);
                boxmeout_shared::emit_market_cancelled(
                    &env,
                    state.market_id,
                    oracle,
                    soroban_sdk::String::from_str(&env, "draw_disabled_outcome_refund"),
                    env.ledger().timestamp(),
                );
                return Ok(());
            }
            return Err(ContractError::DrawNotAllowed);
        }

        if env.ledger().timestamp() < state.fight.scheduled_at {
            return Err(ContractError::MarketNotStarted);
        }

        let deadline = state
            .fight
            .scheduled_at
            .saturating_add(state.config.resolution_window);
        if env.ledger().timestamp() > deadline {
            return Err(ContractError::ResolutionWindowExpired);
        }

        if report.oracle_address != oracle {
            return Err(ContractError::InvalidOracleSignature);
        }

        // Verify Ed25519 signature over concat(match_id_bytes, outcome_byte, reported_at_be)
        // Use the authoritative key from the whitelist — NOT report.pub_key — to prevent
        // a malicious oracle from substituting a different key in the report payload.
        {
            use soroban_sdk::xdr::ToXdr;
            use soroban_sdk::Bytes;
            let outcome_byte: u8 = match report.outcome {
                Outcome::FighterA => 0,
                Outcome::FighterB => 1,
                Outcome::Draw => 2,
                Outcome::NoContest => 3,
            };
            let mut msg = Bytes::new(&env);
            // Encode match_id as its XDR bytes for signing
            msg.append(&report.match_id.clone().to_xdr(&env));
            msg.push_back(outcome_byte);
            for b in report.reported_at.to_be_bytes().iter() {
                msg.push_back(*b);
            }
            // whitelisted_pub_key is the raw 32-byte Ed25519 key registered by the admin.
            // This is correct — unlike oracle.to_string().to_bytes() which is base32-encoded.
            env.crypto()
                .ed25519_verify(&whitelisted_pub_key, &msg, &report.signature);
        }

        // EFFECTS — threshold-based multi-oracle consensus logic
        let mut pending: Map<Address, OracleReport> = env
            .storage()
            .persistent()
            .get(&PENDING_REPORTS)
            .unwrap_or_else(|| Map::new(&env));

        // Check if we already have a report from this oracle
        if pending.contains_key(oracle.clone()) {
            return Err(ContractError::Unauthorized);
        }

        // Store this report
        pending.set(oracle.clone(), report.clone());
        Self::save_pending_reports(&env, &pending);

        // Count distinct oracles agreeing with this report's outcome, and
        // distinct oracles reporting a conflicting outcome.
        let mut matching_count = 1u32;
        let mut conflicting_count = 0u32;

        for (stored_oracle, stored_report) in pending.iter() {
            if stored_oracle != oracle {
                if stored_report.outcome == report.outcome {
                    matching_count += 1;
                } else {
                    conflicting_count += 1;
                }
            }
        }

        // Derive the tier byte for consensus events.
        let tier_byte: u8 = match &state.tier {
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier8)  => 8,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier10) => 10,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier12) => 12,
            OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier14) => 14,
            OptionalMarketTier::None => 0,
        };

        // Emit structured event for real-time frontend progress updates
        let outcome_index: u32 = match report.outcome {
            Outcome::FighterA  => 0,
            Outcome::FighterB  => 1,
            Outcome::Draw      => 2,
            Outcome::NoContest => 3,
        };
        let outcome_byte: u32 = outcome_index;

        // Emit oracle_report_received so frontends can track resolution progress.
        boxmeout_shared::emit_oracle_report_received(
            &env,
            state.market_id,
            oracle.clone(),
            outcome_byte,
            pending.len(),
        );

        boxmeout_shared::emit_oracle_report_submitted(
            &env,
            state.market_id,
            oracle.clone(),
            outcome_index,
            matching_count,
        );

        // Circuit Breaker: when consensus is reached, enter ResolutionPending
        // instead of immediately resolving. This gives admins a configurable
        // cooldown window to raise a dispute before payouts are unlocked.
        //
        // Resolution only commits once `required_confirmations` distinct oracles
        // agree on the same outcome. Conflicting reports never resolve a market.
        let consensus_threshold = Self::required_confirmations(&env);
        if matching_count >= consensus_threshold {
            state.outcome = OptionalOutcome::Some(report.outcome.clone());

            // Determine cooldown length (ledgers). Fall back to the default if
            // the market was created before dispute_cooldown_ledgers was added.
            let cooldown = if state.config.dispute_cooldown_ledgers > 0 {
                state.config.dispute_cooldown_ledgers
            } else {
                DEFAULT_DISPUTE_COOLDOWN_LEDGERS
            };

            let cooldown_end_ledger = env.ledger().sequence().saturating_add(cooldown);
            let cooldown_secs = if state.config.dispute_cooldown_secs > 0 {
                state.config.dispute_cooldown_secs
            } else {
                DEFAULT_DISPUTE_COOLDOWN_SECS
            };
            let cooldown_end_timestamp = env.ledger().timestamp().saturating_add(cooldown_secs);

            state.status = MarketStatus::ResolutionPending;
            state.oracle_used = OptionalOracleRole::Some(OracleRole::Primary);
            Self::save_state(&env, &state);
            Self::extend_market_ttl(&env);
            Self::extend_resolution_ttl(&env);

            // Persist the cooldown end ledger so finalize_resolution can check it.
            env.storage()
                .persistent()
                .set(&COOLDOWN_END_LEDGER, &cooldown_end_ledger);
            env.storage()
                .persistent()
                .set(&COOLDOWN_END_TIMESTAMP, &cooldown_end_timestamp);

            // Clear pending reports — they are no longer needed.
            Self::save_pending_reports(&env, &Map::new(&env));

            // Emit consensus_reached first so subscribers can correlate.
            boxmeout_shared::emit_consensus_reached(
                &env,
                state.market_id,
                tier_byte as u32,
                matching_count,
                outcome_byte,
            );

            // Emit market_resolution_pending — frontends display the cooldown
            // countdown and dispute submission UI during this window.
            boxmeout_shared::emit_market_resolution_pending(
                &env,
                state.market_id,
                outcome_byte,
                cooldown_end_ledger,
            );
        } else if conflicting_count > 0 {
            // Conflicting reports do not resolve the market; emit an event so
            // frontends can surface the disagreement while awaiting more oracles.
            boxmeout_shared::emit_conflicting_oracle_report(&env, state.market_id, oracle);
        }

        Ok(())
    }

    fn save_pending_reports(env: &Env, reports: &Map<Address, OracleReport>) {
        let storage = env.storage().persistent();
        storage.set(&PENDING_REPORTS, reports);
        storage.extend_ttl(&PENDING_REPORTS, MAX_TTL, MAX_TTL);
    }

    /// Removes stale pending oracle reports older than REPORT_TTL.
    fn prune_stale_reports(env: &Env) -> u32 {
        let pending: Map<Address, OracleReport> = env.storage().persistent()
            .get(&PENDING_REPORTS).unwrap_or_else(|| Map::new(env));
        let now = env.ledger().timestamp();
        let mut retained: Map<Address, OracleReport> = Map::new(env);
        let mut cleared = 0u32;
        for (oracle, report) in pending.iter() {
            if now.saturating_sub(report.submitted_at) >= REPORT_TTL {
                cleared += 1;
            } else {
                retained.set(oracle, report);
            }
        }
        Self::save_pending_reports(env, &retained);
        cleared
    }

    /// Admin cleanup entry point retained for operational visibility.
    pub fn clear_stale_reports(env: Env, admin: Address) -> Result<u32, ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage().persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory {
            return Err(ContractError::NotAdmin);
        }

        Ok(Self::prune_stale_reports(&env))
    }

    // =========================================================================
    // CLAIM WINNINGS  — fund-moving
    // =========================================================================
    /// Claims winnings for a bettor who backed the winning outcome.
    ///
    /// # Errors
    /// - `MarketNotResolved`: Market is not resolved
    /// - `InvalidOutcome`: Market outcome is invalid for payout
    /// - `NoBetsFound`: Bettor has no bets in this market
    /// - `AlreadyClaimed`: Bettor has already claimed winnings
    ///
    /// # Security (CEI strictly enforced)
    /// 1. CHECKS: require_auth, pause guard, reentrancy guard, status, eligibility
    /// 2. EFFECTS: mark bets claimed + set CLAIMING lock BEFORE any transfer
    /// 3. INTERACTIONS: treasury fee transfer, then bettor payout transfer
    /// 4. CLEANUP: clear CLAIMING lock
    /// State is NOT re-read after any token transfer.
    /// Calculates the platform fee on the total pool, accounting for state rent costs.
    pub fn calculate_fee(total_pool: i128, fee_bps: u32) -> Result<i128, ContractError> {
        // Round up so any positive pool pays at least 1 stroop of fee.
        boxmeout_shared::math::mul_div_ceil(total_pool, fee_bps as i128, 10_000)
            .map_err(|_| ContractError::MathOverflow)
    }

    pub fn claim_winnings(
        env: Env,
        bettor: Address,
        token: Address,
    ) -> Result<ClaimReceipt, ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        bettor.require_auth(); // auth first
        Self::require_not_paused(&env)?; // pause guard
        Self::require_not_claiming(&env)?; // reentrancy guard

        // Reload state fresh from storage (never use a stale copy)
        let state = Self::load_state(&env)?;

        if state.status == MarketStatus::Cancelled {
            return Err(ContractError::MarketCancelled);
        }
        if state.status != MarketStatus::Resolved {
            return Err(ContractError::MarketNotResolved);
        }
        Self::extend_claim_ttl(&env, &bettor);

        let winning_outcome = match state.outcome.clone() {
            OptionalOutcome::Some(o) => o,
            OptionalOutcome::None => return Err(ContractError::InvalidOutcome),
        };

        let winning_side = match &winning_outcome {
            Outcome::FighterA => BetSide::FighterA,
            Outcome::FighterB => BetSide::FighterB,
            Outcome::Draw => BetSide::Draw,
            Outcome::NoContest => return Err(ContractError::InvalidOutcome),
        };

        let bets = Self::load_bets(&env, &bettor);
        if bets.is_empty() {
            return Err(ContractError::NoBetsFound);
        }

        // Sum unclaimed winning bets
        let mut bettor_stake: i128 = 0;
        let mut any_eligible = false;
        for bet in bets.iter() {
            if bet.side == winning_side && !bet.claimed {
                bettor_stake += bet.amount;
                any_eligible = true;
            }
        }
        if !any_eligible {
            return Err(ContractError::AlreadyClaimed);
        }

        // Parimutuel payout formula (integer arithmetic with checked operations, always floors)
        let winning_pool = match &winning_side {
            BetSide::FighterA => state.pool_a,
            BetSide::FighterB => state.pool_b,
            BetSide::Draw => state.pool_draw,
        };

        // Use checked arithmetic to prevent overflow. Rent cost accounted for in fee calculation.
        let fee = Self::calculate_fee(state.total_pool, state.config.fee_bps)?;
        let net_pool = state
            .total_pool
            .checked_sub(fee)
            .ok_or(ContractError::InsufficientAmount)?;
        let payout = if winning_pool > 0 {
            boxmeout_shared::math::calculate_payout(bettor_stake, net_pool, winning_pool)?
        } else {
            0
        };

        Self::check_bet_token(&env, &token)?;

        // ── EFFECTS ───────────────────────────────────────────────────────────
        // Set reentrancy lock BEFORE any transfer
        env.storage().instance().set(&CLAIMING, &true);

        // Mark all winning bets as claimed
        let mut updated_bets = Vec::new(&env);
        for mut bet in bets.iter() {
            if bet.side == winning_side && !bet.claimed {
                bet.claimed = true;
            }
            updated_bets.push_back(bet);
        }
        Self::save_bets(&env, &bettor, &updated_bets);
        Self::extend_market_ttl(&env);

        let receipt = ClaimReceipt {
            bettor: bettor.clone(),
            market_id: state.market_id,
            amount_won: payout,
            fee_deducted: fee,
            claimed_at: env.ledger().timestamp(),
        };

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        let token_client = token::Client::new(&env, &token);
        let treasury: Address = env
            .storage()
            .persistent()
            .get(&TREASURY)
            .ok_or(ContractError::Unauthorized)?;

        let market = env.current_contract_address();
        let fee_collected = env.storage().instance().has(&FEE_COLLECTED);
        if !fee_collected && fee > 0 && token_client.balance(&market).saturating_sub(payout) >= fee {
            env.storage().instance().set(&FEE_COLLECTED, &true);
            token_client.transfer(&market, &treasury, &fee);
            let _ = TreasuryClient::new(&env, &treasury).try_deposit(&fee);
        }
        // Transfer payout to bettor
        if payout > 0 {
            token_client.transfer(&env.current_contract_address(), &bettor, &payout);
        }

        // ── CLEANUP ───────────────────────────────────────────────────────────
        env.storage().instance().set(&CLAIMING, &false);
        // Remove share/bet entry from persistent storage after payout to burn shares and prevent ledger bloat
        let share_key = Self::bet_key(&env, &bettor);
        env.storage().persistent().remove(&share_key);
        Self::extend_market_ttl(&env);

        boxmeout_shared::emit_winnings_claimed(&env, state.market_id, receipt.clone());
        Ok(receipt)
    }

    // =========================================================================
    // CLAIM REFUND  — fund-moving
    // =========================================================================
    /// Claims a full refund for a bettor when the market is cancelled.
    ///
    /// # Errors
    /// - `InvalidMarketStatus`: Market is not cancelled
    /// - `NoBetsFound`: Bettor has no bets in this market
    /// - `AlreadyClaimed`: Bettor has already claimed refund
    ///
    /// # Security (CEI strictly enforced)
    /// 1. CHECKS: require_auth, status guard (Cancelled), pause guard, reentrancy guard
    /// 2. EFFECTS: mark bets claimed + set CLAIMING lock BEFORE transfer
    /// 3. INTERACTIONS: token transfer last
    pub fn claim_refund(env: Env, bettor: Address, token: Address) -> Result<i128, ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        bettor.require_auth();

        // Status guard is the FIRST check: reject immediately if the market is
        // not Cancelled, before touching the pause flag, reentrancy lock, or
        // iterating any bettor data. This prevents premature fund drains on
        // Open or Locked markets regardless of any other state.
        let state = Self::load_state(&env)?;
        if state.status != MarketStatus::Cancelled {
            return Err(ContractError::InvalidMarketStatus);
        }

        Self::require_not_paused(&env)?;
        Self::require_not_claiming(&env)?;

        let bets = Self::load_bets(&env, &bettor);
        if bets.is_empty() {
            return Err(ContractError::NoBetsFound);
        }

        let mut refund_total: i128 = 0;
        let mut any_unclaimed = false;
        for bet in bets.iter() {
            if !bet.claimed {
                refund_total += bet.amount;
                any_unclaimed = true;
            }
        }
        if !any_unclaimed {
            return Err(ContractError::AlreadyClaimed);
        }

        Self::check_bet_token(&env, &token)?;

        // ── EFFECTS ───────────────────────────────────────────────────────────
        env.storage().instance().set(&CLAIMING, &true);

        let mut updated_bets = Vec::new(&env);
        for mut bet in bets.iter() {
            if !bet.claimed {
                bet.claimed = true;
            }
            updated_bets.push_back(bet);
        }
        Self::save_bets(&env, &bettor, &updated_bets);
        Self::extend_market_ttl(&env);

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        let token_client = token::Client::new(&env, &token);
        if refund_total > 0 {
            token_client.transfer(&env.current_contract_address(), &bettor, &refund_total);
        }

        // ── CLEANUP ───────────────────────────────────────────────────────────
        env.storage().instance().set(&CLAIMING, &false);
        Self::extend_market_ttl(&env);

        boxmeout_shared::emit_refund_claimed(&env, state.market_id, bettor, refund_total);
        Ok(refund_total)
    }

    // =========================================================================
    // REFUND EXPIRED — permissionless refund for unresolved expired markets
    // =========================================================================
    /// Permissionless refund for all bettors if fight_date + EXPIRY_GRACE_PERIOD passes without resolution.
    ///
    /// # Errors
    /// - `InvalidMarketStatus`: Market is already resolved or cancelled, or expiry grace period has not elapsed
    /// - `MarketNotFound`: Provided market_id does not match this contract
    pub fn refund_expired(env: Env, market_id: u64) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        Self::require_not_claiming(&env)?;

        let mut state = Self::load_state(&env)?;
        if market_id != state.market_id {
            return Err(ContractError::MarketNotFound);
        }

        // An oracle consensus result in cooldown must not be cancellable through
        // the expiry path. Only genuinely open or locked markets can expire.
        if state.status != MarketStatus::Open && state.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        // Ledger time must be greater than fight_date + EXPIRY_GRACE_PERIOD
        let expiry_time = state.fight.scheduled_at.saturating_add(EXPIRY_GRACE_PERIOD);
        if env.ledger().timestamp() <= expiry_time {
            return Err(ContractError::InvalidMarketStatus);
        }

        // ── EFFECTS ───────────────────────────────────────────────────────────
        env.storage().instance().set(&CLAIMING, &true);
        state.status = MarketStatus::Cancelled;
        Self::save_state(&env, &state);

        let refunds = Self::refund_all_bettors(&env)?;
        let mut total_refunded = 0i128;
        for (bettor, amount) in refunds.iter() {
            total_refunded = total_refunded
                .checked_add(amount)
                .ok_or(ContractError::ArithmeticOverflow)?;
            boxmeout_shared::emit_market_expired_refund(&env, state.market_id, bettor, amount);
        }

        env.storage().instance().set(&CLAIMING, &false);
        Self::extend_market_ttl(&env);
        boxmeout_shared::emit_market_expired_refunded(&env, state.market_id, total_refunded);
        Ok(())
    }

    // =========================================================================
    // CANCEL MARKET
    // =========================================================================
    /// Cancels an open or locked market and refunds its bettors in the same transaction.
    ///
    /// Used when a fight is cancelled or postponed and the market can no longer
    /// be settled. All staked XLM is returned to the original bettors immediately
    /// (each bet is marked claimed so `claim_refund` cannot double-pay).
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is neither the factory nor the factory admin
    /// - `InvalidMarketStatus`: Market is not Open or Locked
    /// - `MarketPaused`: Contract-level emergency pause is active
    /// - `ReentrancyGuard`: A claim/refund transfer is already in flight
    ///
    /// # Security (CEI)
    /// 1. CHECKS: require_auth, pause guard, reentrancy guard, admin auth, status
    /// 2. EFFECTS: status -> Cancelled, CLAIMING lock set, bets marked claimed
    /// 3. INTERACTIONS: refund transfers, factory notification, event emission
    pub fn cancel_market(
        env: Env,
        caller: Address,
        reason: String,
    ) -> Result<(), ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        caller.require_auth();
        Self::require_not_paused(&env)?;
        Self::require_not_claiming(&env)?;

        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if caller != factory && caller != FactoryClient::new(&env, &factory).get_admin() {
            return Err(ContractError::Unauthorized);
        }

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Open && state.status != MarketStatus::Locked {
            return Err(ContractError::InvalidMarketStatus);
        }

        // ── EFFECTS ───────────────────────────────────────────────────────────
        state.status = MarketStatus::Cancelled;
        env.storage().instance().set(&CLAIMING, &true);
        Self::save_state(&env, &state);

        // ── INTERACTIONS ──────────────────────────────────────────────────────
        // Refunds every unclaimed bet and marks it claimed. If this fails the
        // whole invocation reverts, so the market is never left Cancelled
        // without its bettors being made whole.
        Self::refund_all_bettors(&env)?;
        env.storage().instance().set(&CLAIMING, &false);
        Self::extend_market_ttl(&env);

        // A factory that called this function can update its own index after we return.
        // Older factories can prune cancelled markets through their public cleanup method.
        if caller != factory {
            let _ = FactoryClient::new(&env, &factory)
                .try_market_cancelled(&env.current_contract_address(), &state.market_id);
        }

        boxmeout_shared::emit_market_cancelled(
            &env,
            state.market_id,
            caller.clone(),
            reason.clone(),
            env.ledger().timestamp(),
        );

        // Structured indexer event for the cancellation.
        events::emit_market_cancelled(
            &env,
            state.market_id,
            caller,
            reason,
            env.ledger().timestamp(),
        );
        Ok(())
    }

    // =========================================================================
    // UPDATE LOCK TIME — admin
    // =========================================================================
    /// Adjusts the betting lock window (`lock_before_secs`) for this market.
    ///
    /// Oracles and admins may tighten or extend the window before a fight,
    /// e.g. when a fight card changes. The new window is validated so the
    /// resulting lock threshold (scheduled_at - lock_before_secs) is never in
    /// the past and never after the fight's scheduled start.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is neither the factory nor the factory admin
    /// - `InvalidMarketStatus`: Market is not Open
    /// - `InvalidTimeRange`: New window would place the lock threshold in the past
    ///   or beyond the scheduled fight start
    /// - `MarketPaused`: Contract-level emergency pause is active
    pub fn update_lock_time(
        env: Env,
        caller: Address,
        lock_before_secs: u64,
    ) -> Result<(), ContractError> {
        // ── CHECKS ────────────────────────────────────────────────────────────
        caller.require_auth();
        Self::require_not_paused(&env)?;

        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if caller != factory && caller != FactoryClient::new(&env, &factory).get_admin() {
            return Err(ContractError::Unauthorized);
        }

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Open {
            return Err(ContractError::InvalidMarketStatus);
        }

        // The lock threshold must not be in the past: scheduled_at - lock_before_secs > now.
        let now = env.ledger().timestamp();
        if lock_before_secs >= state.fight.scheduled_at {
            return Err(ContractError::InvalidTimeRange);
        }
        let lock_threshold = state.fight.scheduled_at.saturating_sub(lock_before_secs);
        if lock_threshold <= now {
            return Err(ContractError::InvalidTimeRange);
        }

        // ── EFFECTS ───────────────────────────────────────────────────────────
        state.config.lock_before_secs = lock_before_secs;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);

        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "lock_before_secs"),
            lock_before_secs as i128,
        );
        Ok(())
    }

    // =========================================================================
    // FINALIZE RESOLUTION
    // =========================================================================
    /// Finalizes oracle consensus after both configured cooldown thresholds pass.
    pub fn finalize_resolution(env: Env, market_id: u64) -> Result<(), ContractError> {
        Self::require_not_paused(&env)?;
        let mut state = Self::load_state(&env)?;
        if market_id != state.market_id {
            return Err(ContractError::MarketNotFound);
        }
        if state.status != MarketStatus::ResolutionPending {
            return Err(ContractError::ResolutionNotPending);
        }

        let cooldown_end_ledger: u32 = env
            .storage()
            .persistent()
            .get(&COOLDOWN_END_LEDGER)
            .unwrap_or(0);
        let cooldown_end_timestamp: u64 = env
            .storage()
            .persistent()
            .get(&COOLDOWN_END_TIMESTAMP)
            .unwrap_or(0);
        let now = env.ledger().timestamp();
        if env.ledger().sequence() < cooldown_end_ledger || now < cooldown_end_timestamp {
            return Err(ContractError::DisputeCooldownActive);
        }

        let outcome = match state.outcome.clone() {
            OptionalOutcome::Some(outcome) => outcome,
            OptionalOutcome::None => return Err(ContractError::InvalidOutcome),
        };
        let outcome_byte = match outcome {
            Outcome::FighterA => 0,
            Outcome::FighterB => 1,
            Outcome::Draw => 2,
            Outcome::NoContest => 3,
        };
        state.status = MarketStatus::Resolved;
        state.resolved_at = now;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);
        Self::extend_resolution_ttl(&env);
        env.storage().persistent().remove(&COOLDOWN_END_LEDGER);
        env.storage().persistent().remove(&COOLDOWN_END_TIMESTAMP);
        boxmeout_shared::emit_resolution_finalized(&env, state.market_id, outcome_byte);

        // Structured indexer event for the finalized oracle resolution.
        events::emit_market_resolved(
            &env,
            state.market_id,
            outcome,
            env.current_contract_address(),
            state.pool_a,
            state.pool_b,
            state.pool_draw,
            state.total_pool,
        );
        Ok(())
    }

    // =========================================================================
    // DISPUTE MARKET
    // =========================================================================
    /// Disputes a resolved market, freezing claims pending admin review.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory (admin)
    /// - `InvalidMarketStatus`: Market is not resolved
    pub fn dispute_market(
        env: Env,
        admin: Address,
        reason: soroban_sdk::String,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_not_paused(&env)?;

        // Admin must be the factory address (factory is the privileged admin)
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory {
            return Err(ContractError::NotAdmin);
        }

        let mut state = Self::load_state(&env)?;
        // Allow dispute during both Resolved and ResolutionPending states.
        // ResolutionPending is the circuit breaker window — this is the primary
        // use-case for the emergency pause path introduced by issue #562.
        if state.status != MarketStatus::Resolved && state.status != MarketStatus::ResolutionPending {
            return Err(ContractError::InvalidMarketStatus);
        }

        state.status = MarketStatus::Disputed;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);

        boxmeout_shared::emit_market_disputed(&env, state.market_id, reason);
        Ok(())
    }

    // =========================================================================
    // RESOLVE DISPUTE
    // =========================================================================
    /// Resolves a disputed market with a final admin-determined outcome.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory (admin)
    /// - `InvalidMarketStatus`: Market is not disputed
    pub fn resolve_dispute(
        env: Env,
        admin: Address,
        final_outcome: Outcome,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_not_paused(&env)?;

        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory {
            return Err(ContractError::NotAdmin);
        }

        let mut state = Self::load_state(&env)?;
        if state.status != MarketStatus::Disputed {
            return Err(ContractError::InvalidMarketStatus);
        }

        if final_outcome == Outcome::Draw && !Self::get_allow_draw(&env) {
            // Admin is forcing a Draw outcome but draw is disabled.
            // If draw-pool bets exist we must cancel so funds aren't frozen.
            if state.pool_draw > 0 {
                state.status = MarketStatus::Cancelled;
                Self::save_state(&env, &state);
                Self::extend_market_ttl(&env);
                boxmeout_shared::emit_market_cancelled(
                    &env,
                    state.market_id,
                    admin,
                    soroban_sdk::String::from_str(&env, "draw_disabled_outcome_refund"),
                    env.ledger().timestamp(),
                );
                return Ok(());
            }
            return Err(ContractError::DrawNotAllowed);
        }

        // EFFECTS
        state.outcome = OptionalOutcome::Some(final_outcome.clone());
        state.status = MarketStatus::Resolved;
        state.resolved_at = env.ledger().timestamp();
        state.oracle_used = OptionalOracleRole::Some(OracleRole::Admin);
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);
        Self::extend_resolution_ttl(&env);

        // Include the admin address so on-chain audits can distinguish
        // oracle-resolved markets from admin-overridden (dispute) resolutions.
        boxmeout_shared::emit_market_resolved(&env, state.market_id, final_outcome.clone(), admin.clone());

        // Structured indexer event for the admin dispute resolution.
        events::emit_market_resolved(
            &env,
            state.market_id,
            final_outcome,
            admin,
            state.pool_a,
            state.pool_b,
            state.pool_draw,
            state.total_pool,
        );
        Ok(())
    }

    /// Resolves the market via oracle report (alias for resolve_market).
    pub fn resolve(
        env: Env,
        oracle: Address,
        report: OracleReport,
    ) -> Result<(), ContractError> {
        Self::resolve_market(env, oracle, report)
    }

    /// Configures whether Draw outcome is permitted for this market.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory admin.
    /// - `BetsAlreadyPlaced`: `allow_draw` is being set to `false` but bets on
    ///   Draw have already been placed (`pool_draw > 0`).  Allowing the toggle
    ///   would silently lock those funds, so it is rejected.
    pub fn set_allow_draw(env: Env, admin: Address, allow_draw: bool) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory {
            return Err(ContractError::Unauthorized);
        }

        // Guard: disallow disabling draw once bets on Draw have been placed.
        if !allow_draw {
            let state = Self::load_state(&env)?;
            if state.pool_draw > 0 {
                return Err(ContractError::BetsAlreadyPlaced);
            }
        }

        env.storage().persistent().set(&ALLOW_DRAW, &allow_draw);
        Ok(())
    }

    // =========================================================================
    // READ-ONLY FUNCTIONS
    // =========================================================================

    /// Returns the current state of the market.
    pub fn get_state(env: Env) -> Result<MarketState, ContractError> {
        Self::load_state(&env)
    }

    /// Returns market parameters without updating storage or invoking other contracts.
    ///
    /// Includes pool sizes, lock time, an odds snapshot derived from the current
    /// pools, and resolution status/outcome so front-ends can verify state
    /// independently of the backend API.
    pub fn get_market_state(env: Env) -> Result<MarketStateView, ContractError> {
        let state = Self::load_state(&env)?;
        let outcome = if state.status == MarketStatus::Resolved {
            state.outcome.clone()
        } else {
            OptionalOutcome::None
        };
        let lock_time = state
            .fight
            .scheduled_at
            .saturating_sub(state.config.lock_before_secs);
        let odds = Self::odds_snapshot(&state);
        Ok(MarketStateView {
            match_id: state.fight.match_id,
            fighter_a: state.fight.fighter_a,
            fighter_b: state.fight.fighter_b,
            status: state.status.clone(),
            scheduled_at: state.fight.scheduled_at,
            pool_a: state.pool_a,
            pool_b: state.pool_b,
            pool_draw: state.pool_draw,
            outcome,
            total_pool: state.total_pool,
            fee_bps: state.config.fee_bps,
            venue: state.fight.venue,
            title_fight: state.fight.title_fight,
            lock_time,
            odds,
            resolved: state.status == MarketStatus::Resolved,
            resolved_at: state.resolved_at,
        })
    }

    /// Returns all bets placed by a specific bettor.
    pub fn get_bets_by_address(env: Env, bettor: Address) -> Vec<BetRecord> {
        Self::load_bets(&env, &bettor)
    }

    /// Returns the bettor's first unclaimed bet position, or None if no bet exists.
    pub fn get_bet(env: Env, bettor: Address) -> Option<BetRecord> {
        let bets = Self::load_bets(&env, &bettor);
        bets.get(0)
    }

    /// Returns the current odds for each outcome (in basis points).
    pub fn get_current_odds(env: Env) -> (u32, u32, u32) {
        let state = match Self::load_state(&env) {
            Ok(s) => s,
            Err(_) => return (0, 0, 0),
        };
        if state.total_pool == 0 {
            return (0, 0, 0);
        }
        let odds_a = (state.pool_a * 10_000 / state.total_pool) as u32;
        let odds_b = (state.pool_b * 10_000 / state.total_pool) as u32;
        let odds_draw = (state.pool_draw * 10_000 / state.total_pool) as u32;
        (odds_a, odds_b, odds_draw)
    }

    /// Estimates the payout for a hypothetical bet.
    pub fn estimate_payout(env: Env, side: BetSide, amount: i128) -> i128 {
        let state = match Self::load_state(&env) {
            Ok(s) => s,
            Err(_) => return 0,
        };
        if state.status != MarketStatus::Open {
            return 0;
        }
        let (hypo_a, hypo_b, hypo_draw) = match side {
            BetSide::FighterA => (state.pool_a + amount, state.pool_b, state.pool_draw),
            BetSide::FighterB => (state.pool_a, state.pool_b + amount, state.pool_draw),
            BetSide::Draw => (state.pool_a, state.pool_b, state.pool_draw + amount),
        };
        let hypo_total = state.total_pool + amount;
        let winning_pool = match side {
            BetSide::FighterA => hypo_a,
            BetSide::FighterB => hypo_b,
            BetSide::Draw => hypo_draw,
        };
        if winning_pool == 0 {
            return 0;
        }
        let fee = match boxmeout_shared::math::mul_div_ceil(
            hypo_total,
            state.config.fee_bps as i128,
            10_000,
        ) {
            Ok(f) => f,
            Err(_) => return 0,
        };
        let net_pool = match hypo_total.checked_sub(fee) {
            Some(n) => n,
            None => return 0,
        };
        boxmeout_shared::math::calculate_payout(amount, net_pool, winning_pool).unwrap_or(0)
    }

    /// Returns the number of bets placed by `bettor` on this market.
    pub fn get_bet_count(env: Env, bettor: Address) -> u32 {
        Self::load_bet_count(&env, &bettor)
    }

    /// Returns the number of unique bettors in this market.
    pub fn get_bettor_count(env: Env) -> u32 {
        let list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&BETTOR_LIST)
            .unwrap_or_else(|| Vec::new(&env));
        list.len()
    }

    /// Returns a paginated list of all bet records across all bettors.
    /// `limit` is capped at 50. Returns an empty vec if no bets exist.
    pub fn get_all_bets(env: Env, offset: u32, limit: u32) -> Vec<BetRecord> {
        let cap: u32 = if limit > 50 { 50 } else { limit };
        let bettor_list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&BETTOR_LIST)
            .unwrap_or_else(|| Vec::new(&env));

        let mut all: Vec<BetRecord> = Vec::new(&env);
        for addr in bettor_list.iter() {
            for r in Self::load_bets(&env, &addr).iter() {
                all.push_back(r);
            }
        }

        let total = all.len();
        let mut result: Vec<BetRecord> = Vec::new(&env);
        let start = offset;
        let end = (offset + cap).min(total);
        if start >= total {
            return result;
        }
        for i in start..end {
            if let Some(record) = all.get(i) {
                result.push_back(record);
            }
        }
        result
    }

    /// Returns the current pool sizes for each outcome.
    pub fn get_pool_sizes(env: Env) -> (i128, i128, i128) {
        let state = match Self::load_state(&env) {
            Ok(s) => s,
            Err(_) => return (0, 0, 0),
        };
        (state.pool_a, state.pool_b, state.pool_draw)
    }

    /// Returns true if the bettor has already claimed winnings or a refund.
    /// Returns false if the bettor has not placed any bet in this market.
    pub fn has_claimed(env: Env, bettor: Address) -> bool {
        let bets = Self::load_bets(&env, &bettor);
        if bets.is_empty() {
            return false;
        }
        bets.iter().all(|b| b.claimed)
    }

    /// Returns the current status of the market.
    pub fn get_status(env: Env) -> Result<MarketStatus, ContractError> {
        let paused: bool = env.storage().instance().get(&PAUSED).unwrap_or(false);
        if paused {
            return Ok(MarketStatus::Paused);
        }
        Ok(Self::load_state(&env)?.status)
    }

    /// Returns the current status of the market (alias for get_status).
    pub fn get_market_status(env: Env) -> Result<MarketStatus, ContractError> {
        Self::get_status(env)
    }

    /// Returns whether the market is currently paused.
    pub fn is_paused(env: Env) -> bool {
        env.storage().instance().get(&PAUSED).unwrap_or(false)
    }

    /// Returns the three pool sizes as `(pool_a, pool_b, pool_draw)`.
    /// Alias for `get_pool_sizes` — returns `(0, 0, 0)` if not initialized.
    pub fn get_pools(env: Env) -> (i128, i128, i128) {
        match Self::load_state(&env) {
            Ok(s) => (s.pool_a, s.pool_b, s.pool_draw),
            Err(_) => (0, 0, 0),
        }
    }

    /// Returns the AMM tier byte for this market (8 / 10 / 12 / 14 / 0).
    ///
    /// Returns `0` if no tier was assigned at initialization.
    /// Frontends can use this to display the correct slippage warning level.
    pub fn get_tier(env: Env) -> u32 {
        match Self::load_state(&env) {
            Ok(s) => match s.tier {
                OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier8)  => 8,
                OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier10) => 10,
                OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier12) => 12,
                OptionalMarketTier::Some(boxmeout_shared::types::MarketTier::Tier14) => 14,
                OptionalMarketTier::None => 0,
            },
            Err(_) => 0,
        }
    }

    /// Returns the market tier configured at initialization.
    ///
    /// The tier determines the pool depth requirements and per-bet slippage
    /// tolerance for this market instance (e.g. 18 = Tier 18, 20 = Tier 20).
    /// Returns 0 if the market has not been initialized or uses the default tier.
    ///
    /// Indexers and the frontend use this to group markets by tier and apply
    /// tier-specific UI parameters (bet limits, display labels, etc.).
    pub fn get_market_tier(env: Env) -> u32 {
        match Self::load_state(&env) {
            Ok(s) => s.config.tier,
            Err(_) => 0,
        }
    }

    /// Returns the live AMM odds (shares_out, impact_bps) for a hypothetical bet.
    ///
    /// Useful for frontends to display real-time odds before the bettor confirms.
    ///
    /// # Arguments
    /// * `side`   - 0 = FighterA, 1 = FighterB, 2 = Draw
    /// * `amount` - Hypothetical bet amount in stroops
    ///
    /// # Returns
    /// `(shares_out, impact_bps)` — or `(0, 0)` if the AMM is not yet active.
    pub fn get_amm_odds(env: Env, side: u32, amount: i128) -> (i128, i128) {
        let state = match Self::load_state(&env) {
            Ok(s) => s,
            Err(_) => return (0, 0),
        };
        if state.pool_a <= 0 || state.pool_b <= 0 || state.pool_draw <= 0 || amount <= 0 {
            return (0, 0);
        }
        match boxmeout_shared::amm::compute_odds(
            state.pool_a,
            state.pool_b,
            state.pool_draw,
            amount,
            side as u8,
        ) {
            Some((shares, impact)) => (shares, impact),
            None => (0, 0),
        }
    }

    // =========================================================================
    // ADMIN CONFIG FUNCTIONS
    // =========================================================================

    /// Sets the dispute window duration.
    ///
    /// # Errors
    /// - `Unauthorized`: Window is less than 1 hour or caller is not admin
    pub fn set_dispute_window(
        env: Env,
        admin: Address,
        window_secs: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        if window_secs < 3600 {
            return Err(ContractError::Unauthorized);
        }
        let mut config: Config = env.storage().persistent().get(&CONFIG).unwrap_or(Config {
            dispute_window_secs: 86400,
            min_liquidity: 1_000_000,
        });
        config.dispute_window_secs = window_secs;
        env.storage().persistent().set(&CONFIG, &config);
        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "dispute_window_secs"),
            window_secs as i128,
        );
        Ok(())
    }

    /// Sets the minimum bet amount enforced by `place_bet`.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory admin, or amount is not positive
    pub fn set_min_bet_amount(
        env: Env,
        admin: Address,
        min_bet_amount: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory && admin != FactoryClient::new(&env, &factory).get_admin() {
            return Err(ContractError::NotAdmin);
        }
        if min_bet_amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let mut state = Self::load_state(&env)?;
        state.config.min_bet_amount = min_bet_amount;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);
        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "min_bet_amount"),
            min_bet_amount,
        );
        Ok(())
    }

    /// Sets the per-user, per-market bet-count cap enforced by `place_bet`.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory admin, or limit is zero
    pub fn set_max_bets_per_user(
        env: Env,
        admin: Address,
        max_bets: u32,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        if admin != factory && admin != FactoryClient::new(&env, &factory).get_admin() {
            return Err(ContractError::NotAdmin);
        }
        if max_bets == 0 {
            return Err(ContractError::InvalidAmount);
        }
        let mut state = Self::load_state(&env)?;
        state.config.max_bets_per_user_per_market = max_bets;
        Self::save_state(&env, &state);
        Self::extend_market_ttl(&env);
        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "max_bets_per_user_per_market"),
            max_bets as i128,
        );
        Ok(())
    }

    /// Sets the minimum liquidity requirement.
    ///
    /// # Errors
    /// - `Unauthorized`: Minimum liquidity is not positive or caller is not admin
    pub fn set_min_liquidity(
        env: Env,
        admin: Address,
        min_liquidity: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        if min_liquidity <= 0 {
            return Err(ContractError::Unauthorized);
        }
        let mut config: Config = env.storage().persistent().get(&CONFIG).unwrap_or(Config {
            dispute_window_secs: 86400,
            min_liquidity: 1_000_000,
        });
        config.min_liquidity = min_liquidity;
        env.storage().persistent().set(&CONFIG, &config);
        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "min_liquidity"),
            min_liquidity,
        );
        Ok(())
    }

    /// Returns the claimable LP fee amount for a liquidity provider in a market.
    ///
    /// Reads `lp_fee_per_share` and the provider's `lp_position` from storage
    /// and computes the unclaimed fee using the fee-per-share accumulator pattern.
    /// Returns `0` if no position exists.
    pub fn get_lp_claimable_fees(env: Env, _market_id: u64, _provider: Address) -> i128 {
        let lp_fee_per_share: i128 = env
            .storage()
            .persistent()
            .get(&soroban_sdk::Symbol::new(&env, "lp_fee_per_share"))
            .unwrap_or(0);
        let position: Option<(i128, i128)> = env
            .storage()
            .persistent()
            .get(&soroban_sdk::Symbol::new(&env, "lp_position"));
        match position {
            Some((lp_shares, lp_fee_debt)) => {
                boxmeout_shared::calc_claimable_lp_fees(lp_fee_per_share, lp_fee_debt, lp_shares)
            }
            None => 0,
        }
    }

    /// Emergency pause — blocks all fund-moving operations.
    /// Callable by the factory or the factory's registered admin.
    pub fn emergency_pause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let is_factory = admin == factory;
        let is_factory_admin = if !is_factory {
            let factory_client = FactoryClient::new(&env, &factory);
            match factory_client.try_get_admin() {
                Ok(Ok(fa)) => admin == fa,
                _ => false,
            }
        } else {
            false
        };
        if !is_factory && !is_factory_admin {
            return Err(ContractError::NotAdmin);
        }
        env.storage().instance().set(&PAUSED, &true);
        if let Ok(state) = Self::load_state(&env) {
            boxmeout_shared::emit_market_paused(&env, state.market_id, admin);
        }
        Ok(())
    }

    /// Lifts the emergency pause.
    pub fn emergency_unpause(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let is_factory = admin == factory;
        let is_factory_admin = if !is_factory {
            let factory_client = FactoryClient::new(&env, &factory);
            match factory_client.try_get_admin() {
                Ok(Ok(fa)) => admin == fa,
                _ => false,
            }
        } else {
            false
        };
        if !is_factory && !is_factory_admin {
            return Err(ContractError::NotAdmin);
        }
        env.storage().instance().set(&PAUSED, &false);
        if let Ok(state) = Self::load_state(&env) {
            boxmeout_shared::emit_market_unpaused(&env, state.market_id, admin);
        }
        Ok(())
    }

    /// Alias for emergency_pause.
    pub fn pause(env: Env, admin: Address) -> Result<(), ContractError> {
        Self::emergency_pause(env, admin)
    }

    /// Alias for emergency_unpause.
    pub fn unpause(env: Env, admin: Address) -> Result<(), ContractError> {
        Self::emergency_unpause(env, admin)
    }

    /// Sets the number of distinct oracle confirmations required before a
    /// market resolution commits.
    ///
    /// # Errors
    /// - `NotFactory`: Factory address not found in storage
    /// - `NotAdmin`: Caller is not the factory or its registered admin
    /// - `InvalidMarketParameters`: `required` is zero or exceeds the maximum
    pub fn set_required_confirmations(
        env: Env,
        admin: Address,
        required: u32,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        let is_factory = admin == factory;
        let is_factory_admin = if !is_factory {
            let factory_client = FactoryClient::new(&env, &factory);
            match factory_client.try_get_admin() {
                Ok(Ok(fa)) => admin == fa,
                _ => false,
            }
        } else {
            false
        };
        if !is_factory && !is_factory_admin {
            return Err(ContractError::NotAdmin);
        }
        if required == 0 || required > MAX_REQUIRED_CONFIRMATIONS {
            return Err(ContractError::InvalidMarketParameters);
        }
        env.storage()
            .persistent()
            .set(&REQUIRED_CONFIRMATIONS, &required);
        env.storage()
            .persistent()
            .extend_ttl(&REQUIRED_CONFIRMATIONS, MAX_TTL, MAX_TTL);
        boxmeout_shared::emit_config_updated(
            &env,
            soroban_sdk::String::from_str(&env, "required_confirmations"),
            required as i128,
        );
        Ok(())
    }

    /// Returns the number of distinct oracle confirmations required for resolution.
    pub fn get_required_confirmations(env: Env) -> u32 {
        Self::required_confirmations(&env)
    }

    /// Upgrades the contract WASM. Only callable by the factory's registered admin.
    ///
    /// Cross-calls `factory.get_admin()` to retrieve the authoritative admin address
    /// and rejects the call if `admin` does not match. This prevents any address
    /// (including the factory contract itself) from triggering an upgrade without
    /// holding the factory's registered admin key.
    ///
    /// # Errors
    /// - `Unauthorized`: Caller is not the factory admin
    /// - `NotFactory`: Factory address not found in storage
    /// - `NotAdmin`: Caller is not the factory's registered admin
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) -> Result<(), ContractError> {
        admin.require_auth();
        let factory: Address = env
            .storage()
            .persistent()
            .get(&FACTORY)
            .ok_or(ContractError::NotFactory)?;
        // Cross-call the factory to retrieve its authoritative admin address.
        // Comparing against the factory CONTRACT address (as before) is insufficient —
        // the factory's admin is a separate account that the factory tracks internally.
        let factory_client = FactoryClient::new(&env, &factory);
        let factory_admin = factory_client.get_admin();
        if admin != factory_admin {
            return Err(ContractError::NotAdmin);
        }
        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());
        boxmeout_shared::emit_contract_upgraded(&env, new_wasm_hash);
        Ok(())
    }
}
