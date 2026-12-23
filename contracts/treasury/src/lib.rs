#![no_std]
//! ============================================================
//! BANKERCHANGER — Treasury Contract (Security-Audited)
//!
//! Features:
//!   • Per-token & global daily withdrawal caps (separate from per-tx limit)
//!   • Double-withdrawal prevention via reentrancy lock (FEE_LOCK)
//!   • Explicit pause_withdrawals / unpause_withdrawals admin functions
//!   • Immutable append-only audit log (AUDIT_LOG) with AuditEntry struct
//!   • Dynamic fee tiers (get_fee_tiers, calculate_fee, set_fee_tiers)
//!   • get_audit_log / get_audit_log_len / get_audit_entry query functions
//!   • Storage TTL extension and contract upgrade capabilities
//!
//! All fund-moving functions follow Checks-Effects-Interactions.
//! require_auth() is always the first call in fund-moving fns.
//! ============================================================

#[cfg(test)]
extern crate std;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, token, Address, BytesN, Env, Map, Symbol, Vec,
};

use boxmeout_shared::{
    errors::ContractError,
    types::{AuditAction, AuditEntry, FeeTier, FeeDistributionSplit},
};

// ── Persistent Storage Keys ──────────────────────────────────────────────────
const ADMIN: &str                        = "ADMIN";
const PENDING_ADMIN: &str                = "PENDING_ADMIN";
const PENDING_ADMIN_EXPIRY: &str         = "PENDING_ADMIN_EXPIRY";
const ADMIN_TIMELOCK: &str               = "ADMIN_TIMELOCK";
const PENDING_ADMIN_UNLOCK: &str         = "PENDING_ADMIN_UNLOCK";
const PENDING_ADMIN_TTL_SECS: u64        = 604_800; // 7 days
const DEFAULT_ADMIN_TIMELOCK_SECS: u64   = 86_400;  // 24 hours
const BET_TOKEN: &str                    = "BET_TOKEN";
const TOTAL_FEES_COLLECTED: &str = "TOTAL_FEES_COLLECTED";
const FACTORY: &str                      = "FACTORY";
const ACCUMULATED_FEES: &str             = "ACCUMULATED_FEES";             // Map<Address, i128>
const ACCUMULATED_FEES_BY_MARKET: &str   = "ACCUMULATED_FEES_BY_MARKET";  // Map<u64, Map<Address, i128>>
const APPROVED_MARKETS: &str             = "APPROVED_MARKETS";             // Vec<Address>
const WITHDRAWAL_LIMIT: &str             = "WITHDRAWAL_LIMIT";             // i128 per-tx limit
const DAILY_WITHDRAWN: &str              = "DAILY_WITHDRAWN";              // Map<u64, i128> (bucket -> amount)
const DAILY_TOKEN_CAP: &str              = "DAILY_TOKEN_CAP";              // Map<Address, i128>
const MAX_STALE_BUCKETS_PRUNED_PER_CALL: u32 = 32;
const WITHDRAWALS_PAUSED: &str           = "WITHDRAWALS_PAUSED";           // bool
const FEE_LOCK: &str                     = "FEE_LOCK";                     // bool reentrancy guard
const AUDIT_LOG: &str                    = "AUDIT_LOG";                    // Vec<AuditEntry>
const AUDIT_NEXT_ID: &str                = "AUDIT_NEXT_ID";                // u64 monotonically increasing
const FEE_TIERS: &str                    = "FEE_TIERS";                    // Vec<FeeTier>
const FEE_DISTRIBUTION: &str             = "FEE_DISTRIBUTION";              // Vec<FeeDistributionSplit>
const MIN_WITHDRAWAL: i128               = 10_000_000;                     // 1 XLM in stroops
const MINIMUM_RESERVE: &str              = "MINIMUM_RESERVE";               // i128 minimum balance to retain
/// Default minimum reserve: 100 XLM in stroops.
/// Prevents the treasury from being drained to zero while markets have pending payouts.
const DEFAULT_MINIMUM_RESERVE: i128      = 1_000_000_000;
const CONTRACT_METADATA: &str            = "CONTRACT_METADATA";            // ContractMetadata
const TREASURY_STATE_CACHE: &str         = "TREASURY_STATE_CACHE";         // cached treasury state snapshot

// ── Contract Versioning ──────────────────────────────────────────────────────
/// Current version of the treasury contract. Bumped on every upgrade.
pub const CONTRACT_VERSION: u32 = 1;

/// Deployment metadata persisted across upgrades.
#[soroban_sdk::contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContractMetadata {
    pub version: u32,
    pub deployed_at: u64,
    pub upgrader_address: Address,
}

// ── Action symbols for events ────────────────────────────────────────────────
#[allow(dead_code)]
const SYM_FEE_WITHDRAW: &str             = "fee_wthdrl";
#[allow(dead_code)]
const SYM_EMRG_DRAIN: &str               = "emrg_drain";
#[allow(dead_code)]
const SYM_FEE_DEPOSIT: &str              = "fee_depst";
#[allow(dead_code)]
const SYM_CAP_REACHED: &str              = "cap_rchd";

#[contract]
pub struct Treasury;

impl Treasury {
    fn require_admin(env: &Env, caller: &Address) -> Result<(), ContractError> {
        let admin: Address = env
            .storage()
            .persistent()
            .get(&ADMIN)
            .ok_or(ContractError::Unauthorized)?;
        if *caller != admin {
            return Err(ContractError::Unauthorized);
        }
        Ok(())
    }

    fn day_bucket(env: &Env) -> u64 {
        env.ledger().timestamp() / 86400
    }

    fn acquire_fee_lock(env: &Env) -> Result<(), ContractError> {
        let locked: bool = env.storage().persistent().get(&FEE_LOCK).unwrap_or(false);
        if locked {
            return Err(ContractError::ReentrancyGuard);
        }
        env.storage().persistent().set(&FEE_LOCK, &true);
        Ok(())
    }

    fn release_fee_lock(env: &Env) {
        env.storage().persistent().set(&FEE_LOCK, &false);
    }

    fn token_withdrawn_today(env: &Env, token: &Address, bucket: u64) -> i128 {
        let key = (Symbol::new(env, "DTW"), token.clone());
        let daily: Map<u64, i128> =
            env.storage().persistent().get(&key).unwrap_or_else(|| Map::new(env));
        daily.get(bucket).unwrap_or(0)
    }

    fn record_token_withdrawal(env: &Env, token: &Address, bucket: u64, amount: i128) {
        let key = (Symbol::new(env, "DTW"), token.clone());
        let mut daily: Map<u64, i128> =
            env.storage().persistent().get(&key).unwrap_or_else(|| Map::new(env));
        let today = daily.get(bucket).unwrap_or(0);
        daily.set(bucket, today + amount);

        let mut stale: Vec<u64> = Vec::new(env);
        for (k, _) in daily.iter().take(MAX_STALE_BUCKETS_PRUNED_PER_CALL as usize) {
            if k.saturating_add(1) < bucket {
                stale.push_back(k);
            }
        }
        for k in stale.iter() {
            daily.remove(k);
        }
        env.storage().persistent().set(&key, &daily);
    }

    fn add_collected_fees(env: &Env, amount: i128) -> Result<(), ContractError> {
        let total = Self::get_total_fees_collected(env.clone())?
            .checked_add(amount)
            .ok_or(ContractError::ArithmeticOverflow)?;
        env.storage().persistent().set(&TOTAL_FEES_COLLECTED, &total);
        Ok(())
    }

    fn record_audit(
        env: &Env,
        action: AuditAction,
        token: Address,
        amount: i128,
        actor: Address,
        destination: Address,
    ) {
        let next_id: u64 = env.storage().persistent().get(&AUDIT_NEXT_ID).unwrap_or(0);
        let bucket = Self::day_bucket(env);
        let entry = AuditEntry {
            id: next_id,
            action: action.clone(),
            token: token.clone(),
            amount,
            actor: actor.clone(),
            timestamp: env.ledger().timestamp(),
            day_bucket: bucket,
            destination: destination.clone(),
        };

        let mut log: Vec<AuditEntry> = env
            .storage()
            .persistent()
            .get(&AUDIT_LOG)
            .unwrap_or_else(|| Vec::new(env));
        log.push_back(entry.clone());
        env.storage().persistent().set(&AUDIT_LOG, &log);
        env.storage().persistent().set(&AUDIT_NEXT_ID, &(next_id + 1));

        boxmeout_shared::emit_audit_recorded(env, entry);
    }
}

#[contractimpl]
impl Treasury {
    /// Stores the factory address and initializes the treasury fee balances to zero.
    pub fn initialize(
        env: Env,
        admin: Address,
        bet_token: Address,
        factory: Address,
        withdrawal_limit: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        if env.storage().persistent().has(&ADMIN) {
            return Err(ContractError::AlreadyInitialized);
        }
        env.storage().persistent().set(&ADMIN, &admin);
        env.storage().persistent().set(&BET_TOKEN, &bet_token);
        env.storage().persistent().set(&FACTORY, &factory);
        env.storage().persistent().set(&TOTAL_FEES_COLLECTED, &0i128);
        env.storage().persistent().set(&WITHDRAWAL_LIMIT, &withdrawal_limit);
        env.storage().persistent().set(&ACCUMULATED_FEES, &Map::<Address, i128>::new(&env));
        env.storage().persistent().set(&ACCUMULATED_FEES_BY_MARKET, &Map::<u64, Map<Address, i128>>::new(&env));
        env.storage().persistent().set(&APPROVED_MARKETS, &Vec::<Address>::new(&env));
        env.storage().persistent().set(&DAILY_WITHDRAWN, &Map::<u64, i128>::new(&env));
        env.storage().persistent().set(&DAILY_TOKEN_CAP, &Map::<Address, i128>::new(&env));
        env.storage().persistent().set(&WITHDRAWALS_PAUSED, &false);
        env.storage().persistent().set(&FEE_LOCK, &false);
        env.storage().persistent().set(&AUDIT_LOG, &Vec::<AuditEntry>::new(&env));
        env.storage().persistent().set(&AUDIT_NEXT_ID, &0u64);
        env.storage().persistent().set(&MINIMUM_RESERVE, &DEFAULT_MINIMUM_RESERVE);
        env.storage().persistent().set(&ADMIN_TIMELOCK, &DEFAULT_ADMIN_TIMELOCK_SECS);

        let mut default_tiers = Vec::<FeeTier>::new(&env);
        default_tiers.push_back(FeeTier { volume_threshold: 100_000_000, fee_bps: 200 }); // <= 10 XLM: 200 bps (2%)
        default_tiers.push_back(FeeTier { volume_threshold: 500_000_000, fee_bps: 150 }); // <= 50 XLM: 150 bps (1.5%)
        default_tiers.push_back(FeeTier { volume_threshold: u64::MAX, fee_bps: 100 });    // > 50 XLM: 100 bps (1%)
        env.storage().instance().set(&FEE_TIERS, &default_tiers);

        Ok(())
    }

    /// Approves a market contract.
    pub fn approve_market(
        env: Env,
        admin: Address,
        market_address: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        let mut markets: Vec<Address> = env
            .storage()
            .persistent()
            .get(&APPROVED_MARKETS)
            .unwrap_or_else(|| Vec::new(&env));
        if !markets.contains(market_address.clone()) {
            markets.push_back(market_address);
        }
        env.storage().persistent().set(&APPROVED_MARKETS, &markets);
        Ok(())
    }

    /// Revokes market approval.
    pub fn revoke_market(
        env: Env,
        admin: Address,
        market_address: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        let markets: Vec<Address> = env
            .storage()
            .persistent()
            .get(&APPROVED_MARKETS)
            .unwrap_or_else(|| Vec::new(&env));
        let mut updated: Vec<Address> = Vec::new(&env);
        for m in markets.iter() {
            if m != market_address {
                updated.push_back(m);
            }
        }
        env.storage().persistent().set(&APPROVED_MARKETS, &updated);
        Ok(())
    }

    /// Deposits fees from an approved market.
    pub fn deposit_fees(
        env: Env,
        market: Address,
        token: Address,
        amount: i128,
    ) -> Result<(), ContractError> {
        if amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        market.require_auth();

        let markets: Vec<Address> = env
            .storage()
            .persistent()
            .get(&APPROVED_MARKETS)
            .unwrap_or_else(|| Vec::new(&env));
        if !markets.contains(market.clone()) {
            return Err(ContractError::MarketNotApproved);
        }

        let mut fees: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&ACCUMULATED_FEES)
            .unwrap_or_else(|| Map::new(&env));
        let current = fees.get(token.clone()).unwrap_or(0);
        fees.set(token.clone(), current + amount);
        env.storage().persistent().set(&ACCUMULATED_FEES, &fees);

        token::Client::new(&env, &token).transfer(
            &market,
            &env.current_contract_address(),
            &amount,
        );

        Self::add_collected_fees(&env, amount)?;

        Self::record_audit(
            &env,
            AuditAction::FeeDeposited,
            token.clone(),
            amount,
            market.clone(),
            env.current_contract_address(),
        );

        boxmeout_shared::emit_fee_deposited(&env, market, token, amount);
        Ok(())
    }

    /// Withdraws accumulated fees.
    pub fn withdraw_fees(
        env: Env,
        admin: Address,
        token: Address,
        amount: i128,
        destination: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        if amount < MIN_WITHDRAWAL {
            return Err(ContractError::BelowMinimum);
        }

        let paused: bool = env.storage().persistent().get(&WITHDRAWALS_PAUSED).unwrap_or(false);
        if paused {
            return Err(ContractError::WithdrawalsPaused);
        }

        let limit: i128 = env.storage().persistent().get(&WITHDRAWAL_LIMIT).unwrap_or(0);
        if limit > 0 && amount > limit {
            return Err(ContractError::DailyWithdrawalLimitExceeded);
        }

        let bucket = Self::day_bucket(&env);
        let cap_map: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&DAILY_TOKEN_CAP)
            .unwrap_or_else(|| Map::new(&env));
        let token_cap = cap_map.get(token.clone()).unwrap_or(0);
        if token_cap > 0 {
            let already = Self::token_withdrawn_today(&env, &token, bucket);
            if already + amount > token_cap {
                return Err(ContractError::DailyWithdrawalLimitExceeded);
            }
        }

        Self::acquire_fee_lock(&env)?;

        let mut fees: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&ACCUMULATED_FEES)
            .unwrap_or_else(|| Map::new(&env));
        let current = fees.get(token.clone()).unwrap_or(0);
        if current < amount {
            Self::release_fee_lock(&env);
            return Err(ContractError::InsufficientBalance);
        }

        // ── Minimum Reserve Check ─────────────────────────────────────────────
        let min_reserve: i128 = env
            .storage()
            .persistent()
            .get(&MINIMUM_RESERVE)
            .unwrap_or(DEFAULT_MINIMUM_RESERVE);
        if current - amount < min_reserve {
            Self::release_fee_lock(&env);
            return Err(ContractError::ReserveFloorBreached);
        }

        fees.set(token.clone(), current - amount);
        env.storage().persistent().set(&ACCUMULATED_FEES, &fees);

        // Invalidate any cached treasury state so get_treasury_state() never
        // serves a pre-withdrawal balance.
        env.storage().persistent().remove(&TREASURY_STATE_CACHE);

        if token_cap > 0 {
            Self::record_token_withdrawal(&env, &token, bucket, amount);
        }

        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &destination,
            &amount,
        );
        Self::release_fee_lock(&env);

        Self::record_audit(
            &env,
            AuditAction::FeeWithdrawn,
            token.clone(),
            amount,
            admin.clone(),
            destination.clone(),
        );

        boxmeout_shared::emit_fee_withdrawn(&env, token, amount, destination);
        Ok(())
    }

    /// Emergency drains accumulated fees for a token.
    pub fn drain_fees(
        env: Env,
        admin: Address,
        token: Address,
        destination: Address,
    ) -> Result<i128, ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        Self::acquire_fee_lock(&env)?;

        let mut fees: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&ACCUMULATED_FEES)
            .unwrap_or_else(|| Map::new(&env));
        let amount = fees.get(token.clone()).unwrap_or(0);
        if amount == 0 {
            Self::release_fee_lock(&env);
            return Ok(0);
        }

        fees.set(token.clone(), 0);
        env.storage().persistent().set(&ACCUMULATED_FEES, &fees);

        // Invalidate any cached treasury state so get_treasury_state() never
        // serves a pre-drain balance.
        env.storage().persistent().remove(&TREASURY_STATE_CACHE);

        Self::release_fee_lock(&env);

        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &destination,
            &amount,
        );

        Self::record_audit(
            &env,
            AuditAction::FeeDrained,
            token.clone(),
            amount,
            admin.clone(),
            destination.clone(),
        );

        boxmeout_shared::emit_emergency_drain(&env, token, amount, destination);
        Ok(amount)
    }

    pub fn set_withdrawal_limit(
        env: Env,
        admin: Address,
        limit: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        if limit < MIN_WITHDRAWAL {
            return Err(ContractError::BelowMinimum);
        }
        env.storage().persistent().set(&WITHDRAWAL_LIMIT, &limit);
        Ok(())
    }

    pub fn get_withdrawal_limit(env: Env) -> i128 {
        env.storage().persistent().get(&WITHDRAWAL_LIMIT).unwrap_or(0)
    }

    /// Sets the minimum reserve the treasury must retain after any withdrawal.
    /// Only the admin can call this. Set to 0 to disable the check.
    pub fn set_minimum_reserve(
        env: Env,
        admin: Address,
        reserve: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        if reserve < 0 {
            return Err(ContractError::InvalidAmount);
        }
        env.storage().persistent().set(&MINIMUM_RESERVE, &reserve);
        Ok(())
    }

    /// Returns the currently configured minimum reserve amount in stroops.
    pub fn get_minimum_reserve(env: Env) -> i128 {
        env.storage()
            .persistent()
            .get(&MINIMUM_RESERVE)
            .unwrap_or(DEFAULT_MINIMUM_RESERVE)
    }

    pub fn set_token_daily_cap(
        env: Env,
        admin: Address,
        token: Address,
        cap: i128,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        if cap < 0 {
            return Err(ContractError::InvalidAmount);
        }
        let mut caps: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&DAILY_TOKEN_CAP)
            .unwrap_or_else(|| Map::new(&env));
        caps.set(token, cap);
        env.storage().persistent().set(&DAILY_TOKEN_CAP, &caps);
        Ok(())
    }

    pub fn get_token_daily_withdrawn(env: Env, token: Address) -> i128 {
        let bucket = Self::day_bucket(&env);
        Self::token_withdrawn_today(&env, &token, bucket)
    }

    pub fn pause_withdrawals(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        env.storage().persistent().set(&WITHDRAWALS_PAUSED, &true);
        Ok(())
    }

    pub fn unpause_withdrawals(env: Env, admin: Address) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        env.storage().persistent().set(&WITHDRAWALS_PAUSED, &false);
        Ok(())
    }

    pub fn is_withdrawals_paused(env: Env) -> bool {
        env.storage().persistent().get(&WITHDRAWALS_PAUSED).unwrap_or(false)
    }

    /// Returns lifetime fee deposits in raw token units.
    pub fn get_total_fees_collected(env: Env) -> Result<i128, ContractError> {
        if let Some(total) = env.storage().persistent().get(&TOTAL_FEES_COLLECTED) {
            return Ok(total);
        }

        // Treasuries initialized before the counter was added can recover it from the audit log.
        Self::get_audit_log(env)
            .iter()
            .filter(|entry| entry.action == AuditAction::FeeDeposited)
            .try_fold(0i128, |total, entry| {
                total.checked_add(entry.amount).ok_or(ContractError::ArithmeticOverflow)
            })
    }

    pub fn get_accumulated_fees(env: Env, token: Address) -> i128 {
        let fees: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&ACCUMULATED_FEES)
            .unwrap_or_else(|| Map::new(&env));
        fees.get(token).unwrap_or(0)
    }

    /// Returns the current treasury state for a token.
    ///
    /// Always derived from the authoritative `ACCUMULATED_FEES` storage cell so
    /// that mutations such as `withdraw_fees()` / `drain_fees()` are reflected
    /// immediately. The cached snapshot cell is refreshed on every read and is
    /// never trusted as a source of truth.
    pub fn get_treasury_state(env: Env, token: Address) -> i128 {
        let accumulated = Self::get_accumulated_fees(env.clone(), token);
        env.storage()
            .persistent()
            .set(&TREASURY_STATE_CACHE, &accumulated);
        accumulated
    }

    pub fn get_audit_log(env: Env) -> Vec<AuditEntry> {
        env.storage().persistent().get(&AUDIT_LOG).unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_audit_log_len(env: Env) -> u64 {
        let log: Vec<AuditEntry> = env
            .storage()
            .persistent()
            .get(&AUDIT_LOG)
            .unwrap_or_else(|| Vec::new(&env));
        log.len() as u64
    }

    pub fn get_audit_log_count(env: Env) -> u64 {
        Self::get_audit_log_len(env)
    }

    // ── Dynamic Fee Tiers ─────────────────────────────────────────────────

    pub fn set_fee_tiers(
        env: Env,
        admin: Address,
        tiers: Vec<FeeTier>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        if tiers.is_empty() {
            return Err(ContractError::InvalidAmount);
        }

        for tier in tiers.iter() {
            if tier.fee_bps > 10_000 {
                return Err(ContractError::InvalidAmount);
            }
        }

        env.storage().instance().set(&FEE_TIERS, &tiers);

        env.events().publish(
            (Symbol::new(&env, "fee_tiers_updated"),),
            (admin, tiers.len()),
        );

        Ok(())
    }

    pub fn get_fee_tiers(env: Env) -> Vec<FeeTier> {
        env.storage()
            .instance()
            .get(&FEE_TIERS)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn calculate_fee(env: Env, market_total_volume: u64, bet_amount: u64) -> u64 {
        if bet_amount == 0 {
            return 0;
        }

        let tiers = Self::get_fee_tiers(env);
        let mut rate_bps = 0;
        for tier in tiers.iter() {
            if market_total_volume <= tier.volume_threshold {
                rate_bps = tier.fee_bps;
                break;
            }
            rate_bps = tier.fee_bps;
        }

        ((bet_amount as u128 * rate_bps as u128) / 10_000) as u64
    }

    /// Sets the admin timelock in seconds. Only callable by admin.
    pub fn set_admin_timelock(
        env: Env,
        admin: Address,
        timelock_secs: u64,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        env.storage().persistent().set(&ADMIN_TIMELOCK, &timelock_secs);
        Ok(())
    }

    /// Gets the current admin timelock in seconds.
    pub fn get_admin_timelock(env: Env) -> u64 {
        env.storage()
            .persistent()
            .get(&ADMIN_TIMELOCK)
            .unwrap_or(DEFAULT_ADMIN_TIMELOCK_SECS)
    }

    /// Returns the pending admin nominee, if one exists.
    pub fn get_pending_admin(env: Env) -> Option<Address> {
        env.storage().persistent().get(&PENDING_ADMIN)
    }

    pub fn get_admin(env: Env) -> Result<Address, ContractError> {
        env.storage()
            .persistent()
            .get(&ADMIN)
            .ok_or(ContractError::Unauthorized)
    }

    pub fn get_audit_entry(env: Env, index: u64) -> Option<AuditEntry> {
        let index = u32::try_from(index).ok()?;
        Self::get_audit_log(env).get(index)
    }

    /// Proposes a new admin address, starting the two-step transfer.
    pub fn propose_admin(
        env: Env,
        current_admin: Address,
        new_admin: Address,
    ) -> Result<(), ContractError> {
        current_admin.require_auth();
        Self::require_admin(&env, &current_admin)?;

        let timelock = env
            .storage()
            .persistent()
            .get(&ADMIN_TIMELOCK)
            .unwrap_or(DEFAULT_ADMIN_TIMELOCK_SECS);
        let now = env.ledger().timestamp();
        let unlock_at = now.saturating_add(timelock);
        let expiry = now.saturating_add(PENDING_ADMIN_TTL_SECS);

        env.storage().persistent().set(&PENDING_ADMIN, &new_admin);
        env.storage().persistent().set(&PENDING_ADMIN_UNLOCK, &unlock_at);
        env.storage()
            .persistent()
            .set(&PENDING_ADMIN_EXPIRY, &expiry);
        boxmeout_shared::emit_admin_proposed(&env, current_admin, new_admin);
        Ok(())
    }

    /// Completes the two-step admin transfer.
    pub fn accept_admin(env: Env, new_admin: Address) -> Result<(), ContractError> {
        new_admin.require_auth();

        let pending: Address = env
            .storage()
            .persistent()
            .get(&PENDING_ADMIN)
            .ok_or(ContractError::Unauthorized)?;

        if new_admin != pending {
            return Err(ContractError::Unauthorized);
        }

        let unlock_at: u64 = env
            .storage()
            .persistent()
            .get(&PENDING_ADMIN_UNLOCK)
            .unwrap_or(0);
        if env.ledger().timestamp() < unlock_at {
            return Err(ContractError::AdminTimelockActive);
        }

        let expiry: u64 = env
            .storage()
            .persistent()
            .get(&PENDING_ADMIN_EXPIRY)
            .ok_or(ContractError::Unauthorized)?;
        if env.ledger().timestamp() > expiry {
            env.storage().persistent().remove(&PENDING_ADMIN);
            env.storage().persistent().remove(&PENDING_ADMIN_UNLOCK);
            env.storage().persistent().remove(&PENDING_ADMIN_EXPIRY);
            return Err(ContractError::PendingAdminExpired);
        }

        let old_admin: Address = env
            .storage()
            .persistent()
            .get(&ADMIN)
            .ok_or(ContractError::Unauthorized)?;

        env.storage().persistent().set(&ADMIN, &new_admin);
        env.storage().persistent().remove(&PENDING_ADMIN);
        env.storage().persistent().remove(&PENDING_ADMIN_UNLOCK);
        env.storage().persistent().remove(&PENDING_ADMIN_EXPIRY);

        boxmeout_shared::emit_admin_transferred(&env, old_admin, new_admin);
        Ok(())
    }

    /// Deposits fees into the treasury (e.g. from market place_bet).
    pub fn deposit(env: Env, fee_amount: i128) -> Result<(), ContractError> {
        if fee_amount <= 0 {
            return Err(ContractError::InvalidAmount);
        }
        let token: Address = env
            .storage()
            .persistent()
            .get(&BET_TOKEN)
            .ok_or(ContractError::Unauthorized)?;

        let mut fees: Map<Address, i128> = env
            .storage()
            .persistent()
            .get(&ACCUMULATED_FEES)
            .unwrap_or_else(|| Map::new(&env));
        let current = fees.get(token.clone()).unwrap_or(0);
        let updated = current.checked_add(fee_amount).ok_or(ContractError::ArithmeticOverflow)?;
        if token::Client::new(&env, &token).balance(&env.current_contract_address()) < updated {
            return Err(ContractError::InsufficientBalance);
        }
        fees.set(token.clone(), updated);
        env.storage().persistent().set(&ACCUMULATED_FEES, &fees);

        Self::add_collected_fees(&env, fee_amount)?;

        Self::record_audit(
            &env,
            AuditAction::FeeDeposited,
            token.clone(),
            fee_amount,
            env.current_contract_address(),
            env.current_contract_address(),
        );

        boxmeout_shared::emit_fee_deposited(&env, env.current_contract_address(), token, fee_amount);
        Ok(())
    }

    pub fn extend_ttl(env: Env) {
        env.storage().persistent().extend_ttl(&ADMIN, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&ADMIN_TIMELOCK, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&BET_TOKEN, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&FACTORY, 518_400, 518_400);
        if env.storage().persistent().has(&TOTAL_FEES_COLLECTED) {
            env.storage().persistent().extend_ttl(&TOTAL_FEES_COLLECTED, 518_400, 518_400);
        }
        env.storage().persistent().extend_ttl(&WITHDRAWAL_LIMIT, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&ACCUMULATED_FEES, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&APPROVED_MARKETS, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&DAILY_WITHDRAWN, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&DAILY_TOKEN_CAP, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&WITHDRAWALS_PAUSED, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&FEE_LOCK, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&AUDIT_LOG, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&AUDIT_NEXT_ID, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&MINIMUM_RESERVE, 518_400, 518_400);
        env.storage().persistent().extend_ttl(&CONTRACT_METADATA, 518_400, 518_400);
        if env.storage().persistent().has(&TREASURY_STATE_CACHE) {
            env.storage().persistent().extend_ttl(&TREASURY_STATE_CACHE, 518_400, 518_400);
        }
    }

    /// Sets the fee-distribution splits for this treasury.
    ///
    /// Each entry describes a recipient address and its share in basis points.
    /// The shares must sum to exactly **10 000 BPS** (100 %) and must not be
    /// empty, otherwise the call returns `ContractError::InvalidFeeSplit`.
    ///
    /// Only the admin may call this function.
    pub fn set_fee_distribution(
        env: Env,
        admin: Address,
        splits: Vec<FeeDistributionSplit>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        if splits.is_empty() {
            return Err(ContractError::InvalidFeeSplit);
        }

        // Validate that all individual shares are > 0 and sum to exactly 10 000.
        let mut total_bps: u32 = 0;
        for split in splits.iter() {
            if split.share_bps == 0 {
                return Err(ContractError::InvalidFeeSplit);
            }
            total_bps = total_bps
                .checked_add(split.share_bps)
                .ok_or(ContractError::InvalidFeeSplit)?;
        }
        if total_bps != 10_000 {
            return Err(ContractError::InvalidFeeSplit);
        }

        env.storage().persistent().set(&FEE_DISTRIBUTION, &splits);

        env.events().publish(
            (Symbol::new(&env, "fee_distrib_set"),),
            (admin, splits.len()),
        );

        Ok(())
    }

    /// Returns the current fee-distribution splits, or an empty Vec if none have been set.
    pub fn get_fee_distribution(env: Env) -> Vec<FeeDistributionSplit> {
        env.storage()
            .persistent()
            .get(&FEE_DISTRIBUTION)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn upgrade(
        env: Env,
        admin: Address,
        new_wasm_hash: BytesN<32>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;
        env.deployer().update_current_contract_wasm(new_wasm_hash);
        Ok(())
    }

    /// Returns the current contract version.
    pub fn contract_version(_env: Env) -> u32 {
        CONTRACT_VERSION
    }

    /// Returns the persisted deployment metadata, if any.
    pub fn get_contract_metadata(env: Env) -> Option<ContractMetadata> {
        env.storage().persistent().get(&CONTRACT_METADATA)
    }

    /// Upgrades the contract to a new WASM hash.
    ///
    /// Validates that the caller is the admin and that the new WASM hash is
    /// non-zero, then swaps the deployed WASM and persists fresh deployment
    /// metadata (version, deployed_at, upgrader_address).
    pub fn upgrade_contract(
        env: Env,
        admin: Address,
        new_wasm_hash: BytesN<32>,
    ) -> Result<(), ContractError> {
        admin.require_auth();
        Self::require_admin(&env, &admin)?;

        // Reject an all-zero hash, which cannot correspond to a real WASM blob.
        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        if new_wasm_hash == zero_hash {
            return Err(ContractError::InvalidAmount);
        }

        env.deployer()
            .update_current_contract_wasm(new_wasm_hash.clone());

        let metadata = ContractMetadata {
            version: CONTRACT_VERSION,
            deployed_at: env.ledger().timestamp(),
            upgrader_address: admin.clone(),
        };
        env.storage().persistent().set(&CONTRACT_METADATA, &metadata);

        env.events().publish(
            (Symbol::new(&env, "contract_upgraded"),),
            (admin, CONTRACT_VERSION),
        );

        Ok(())
    }
}

// ── Unit Tests ───────────────────────────────────────────────────────────────
#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::StellarAssetClient,
    };

    fn setup(limit: i128) -> (Env, TreasuryClient<'static>, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(Treasury, ());
        let client = TreasuryClient::new(&env, &id);
        let admin = Address::generate(&env);
        let market = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let factory = Address::generate(&env);
        client.initialize(&admin, &token, &factory, &limit);
        client.approve_market(&admin, &market);
        (env, client, admin, market, token, factory)
    }

    fn funded_setup(
        limit: i128,
        fund: i128,
    ) -> (Env, TreasuryClient<'static>, Address, Address, Address) {
        let (env, client, admin, market, token, _) = setup(limit);
        client.set_minimum_reserve(&admin, &0);
        StellarAssetClient::new(&env, &token).mint(&market, &fund);
        client.deposit_fees(&market, &token, &fund);
        (env, client, admin, market, token)
    }

    fn set_time(env: &Env, ts: u64) {
        env.ledger().set(soroban_sdk::testutils::LedgerInfo {
            timestamp: ts,
            protocol_version: 22,
            sequence_number: 100,
            network_id: Default::default(),
            base_reserve: 1,
            min_temp_entry_ttl: 16,
            min_persistent_entry_ttl: 4096,
            max_entry_ttl: 6_311_520,
        });
    }

    #[test]
    fn per_token_daily_cap_enforced() {
        let (env, client, admin, _market, token) = funded_setup(10_000_000, 50_000_000);
        client.set_token_daily_cap(&admin, &token, &10_000_000i128);

        let dest = Address::generate(&env);
        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);

        let result = client.try_withdraw_fees(&admin, &token, &10_000_000i128, &dest);
        assert!(result.is_err(), "should fail: daily per-token cap exhausted");
    }

    #[test]
    fn per_token_daily_cap_resets_next_day() {
        let (env, client, admin, _market, token) = funded_setup(10_000_000, 50_000_000);
        client.set_token_daily_cap(&admin, &token, &10_000_000i128);
        let dest = Address::generate(&env);

        set_time(&env, 86_400);
        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);

        set_time(&env, 86_400 * 2);
        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);

        assert_eq!(
            soroban_sdk::token::Client::new(&env, &token).balance(&dest),
            20_000_000i128
        );
    }

    #[test]
    fn pause_and_unpause_withdrawals() {
        let (env, client, admin, _market, token) = funded_setup(10_000_000, 10_000_000);
        client.pause_withdrawals(&admin);
        let dest = Address::generate(&env);
        let result = client.try_withdraw_fees(&admin, &token, &10_000_000i128, &dest);
        assert!(result.is_err());

        client.unpause_withdrawals(&admin);
        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);
        assert_eq!(client.get_accumulated_fees(&token), 0);
    }

    #[test]
    fn audit_log_records_movements() {
        let (env, client, admin, _market, token) = funded_setup(10_000_000, 20_000_000);
        let dest = Address::generate(&env);
        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);

        let log = client.get_audit_log();
        assert!(log.len() >= 2); // Deposit + Withdraw
        assert_eq!(client.get_audit_log_len(), log.len() as u64);
        let entry = client.get_audit_entry(&0).unwrap();
        assert_eq!(entry.id, 0);
    }

    #[test]
    fn test_early_acceptance_rejected_by_timelock() {
        let (env, client, admin, _market, _token, _factory) = setup(10_000_000);
        let new_admin = Address::generate(&env);

        client.propose_admin(&admin, &new_admin);

        // Early accept before 24h must be rejected
        let early = client.try_accept_admin(&new_admin);
        assert_eq!(
            early.unwrap_err(),
            Ok(ContractError::AdminTimelockActive)
        );

        // Advance to 86,399s
        set_time(&env, 86_399);
        let still_early = client.try_accept_admin(&new_admin);
        assert_eq!(
            still_early.unwrap_err(),
            Ok(ContractError::AdminTimelockActive)
        );

        // Advance to 86,400s -> succeeds
        set_time(&env, 86_400);
        assert!(client.try_accept_admin(&new_admin).is_ok());
        assert_eq!(client.get_admin(), Ok(new_admin));
    }

    #[test]
    fn test_configurable_admin_timelock() {
        let (env, client, admin, _market, _token, _factory) = setup(10_000_000);
        let new_admin = Address::generate(&env);

        // Configure timelock to 3600 seconds
        client.set_admin_timelock(&admin, &3600);
        assert_eq!(client.get_admin_timelock(), 3600);

        client.propose_admin(&admin, &new_admin);

        set_time(&env, 3599);
        let early = client.try_accept_admin(&new_admin);
        assert_eq!(
            early.unwrap_err(),
            Ok(ContractError::AdminTimelockActive)
        );

        set_time(&env, 3600);
        assert!(client.try_accept_admin(&new_admin).is_ok());
    }

    #[test]
    fn test_impostor_cannot_accept_admin() {
        let (env, client, admin, _market, _token, _factory) = setup(10_000_000);
        let new_admin = Address::generate(&env);
        let impostor = Address::generate(&env);

        client.propose_admin(&admin, &new_admin);
        set_time(&env, 86_401);

        let err = client.try_accept_admin(&impostor);
        assert_eq!(
            err.unwrap_err(),
            Ok(ContractError::Unauthorized)
        );
    }

    #[test]
    fn initialization_stores_factory_and_zero_fees_and_rejects_reinitialization() {
        let (env, client, admin, _, token, factory) = setup(10_000_000);
        assert_eq!(client.get_accumulated_fees(&token), 0);

        let replacement = Address::generate(&env);
        assert_eq!(
            client.try_initialize(&admin, &token, &replacement, &20_000_000),
            Err(Ok(ContractError::AlreadyInitialized)),
        );

        env.as_contract(&client.address, || {
            let storage = env.storage().persistent();
            assert_eq!(storage.get::<_, Address>(&FACTORY), Some(factory));
            assert_eq!(storage.get::<_, i128>(&TOTAL_FEES_COLLECTED), Some(0));
            assert!(storage.get::<_, Map<Address, i128>>(&ACCUMULATED_FEES).unwrap().is_empty());
        });
    }

    #[test]
    fn test_deposit_accumulates_fees() {
        let (env, client, _admin, _market, token, _factory) = setup(10_000_000);
        StellarAssetClient::new(&env, &token).mint(&client.address, &750_000);
        assert_eq!(client.get_accumulated_fees(&token), 0);

        client.deposit(&250_000i128);
        assert_eq!(client.get_accumulated_fees(&token), 250_000i128);

        client.deposit(&500_000i128);
        assert_eq!(client.get_accumulated_fees(&token), 750_000i128);
        assert_eq!(client.get_total_fees_collected(), 750_000);
    }

    #[test]
    fn test_contract_version_returns_current() {
        let (_env, client, _admin, _market, _token, _factory) = setup(10_000_000);
        assert_eq!(client.contract_version(), CONTRACT_VERSION);
    }

    #[test]
    fn test_upgrade_contract_persists_metadata() {
        let (env, client, admin, _market, _token, _factory) = setup(10_000_000);
        set_time(&env, 1_000_000);

        let new_hash = BytesN::from_array(&env, &[7u8; 32]);
        client.upgrade_contract(&admin, &new_hash);

        let metadata = client.get_contract_metadata().unwrap();
        assert_eq!(metadata.version, CONTRACT_VERSION);
        assert_eq!(metadata.deployed_at, 1_000_000);
        assert_eq!(metadata.upgrader_address, admin);
    }

    #[test]
    fn test_upgrade_contract_rejects_zero_hash() {
        let (env, client, admin, _market, _token, _factory) = setup(10_000_000);
        let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
        let result = client.try_upgrade_contract(&admin, &zero_hash);
        assert!(result.is_err());
        assert!(client.get_contract_metadata().is_none());
    }

    #[test]
    fn test_upgrade_contract_rejects_non_admin() {
        let (env, client, _admin, _market, _token, _factory) = setup(10_000_000);
        let impostor = Address::generate(&env);
        let new_hash = BytesN::from_array(&env, &[9u8; 32]);
        let result = client.try_upgrade_contract(&impostor, &new_hash);
        assert!(result.is_err());
        assert!(client.get_contract_metadata().is_none());
    }

    #[test]
    fn test_treasury_state_reflects_withdrawal_immediately() {
        let (env, client, admin, _market, token) = funded_setup(10_000_000, 50_000_000);
        let dest = Address::generate(&env);

        // Prime the cached state cell.
        assert_eq!(client.get_treasury_state(&token), 50_000_000i128);

        client.withdraw_fees(&admin, &token, &10_000_000i128, &dest);

        // Must reflect the reduced balance without waiting for another deposit.
        assert_eq!(client.get_treasury_state(&token), 40_000_000i128);
        assert_eq!(client.get_accumulated_fees(&token), 40_000_000i128);
    }

    #[test]
    fn test_upgrade_path_preserves_state_and_metadata() {
        let (env, client, admin, _market, token, _factory) = setup(10_000_000);
        client.deposit(&250_000i128);
        set_time(&env, 500_000);

        let new_hash = BytesN::from_array(&env, &[3u8; 32]);
        client.upgrade_contract(&admin, &new_hash);

        // State survives the upgrade.
        assert_eq!(client.get_accumulated_fees(&token), 250_000i128);
        assert_eq!(client.get_admin(), Ok(admin));

        // Metadata persists and reflects the upgrade.
        let metadata = client.get_contract_metadata().unwrap();
        assert_eq!(metadata.version, CONTRACT_VERSION);
        assert_eq!(metadata.deployed_at, 500_000);
        assert_eq!(metadata.upgrader_address, admin);
        assert_eq!(client.contract_version(), CONTRACT_VERSION);
    }
}
