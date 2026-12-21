# Storage Key Layout

This document enumerates every storage key constant defined across the `shared`, `market`, `treasury`, and `market_factory` crates, together with its storage type (instance vs. persistent), value type, TTL class, and the consequence of eviction.

Soroban storage has two tiers:

- **Instance storage** — loaded with the contract instance on every invocation. It is cheap to read but is subject to the contract instance TTL, which is extended as a unit. If the instance entry expires, the *entire* contract state stored in instance storage is lost.
- **Persistent storage** — keyed entries that survive independently of the instance but must have their TTL extended explicitly. If a persistent entry expires, only that entry is lost.

TTL classes referenced below:

| Class | Meaning |
| --- | --- |
| `MAX_TTL` | Extended to the maximum allowed TTL on every write/touch. Long-lived, low-churn data. |
| `CLAIM_WINDOW_LEDGERS` | Extended to cover the claim window after market resolution. |
| `REPORT_TTL` | Extended to cover the reporting/dispute window. |
| `518_400` | ~30 days at 5s per ledger. Used for rolling counters and short-lived operational state. |
| Instance TTL | Governed by the contract instance entry; extended whenever the instance is bumped. |

---

## `shared` crate

| Key | Storage | Value type | TTL class | Consequence of eviction |
| --- | --- | --- | --- | --- |
| `STATE` | Instance | `MarketState` (enum: Open / Closed / Resolved / Cancelled) | Instance TTL | Market loses its lifecycle state; resolution and payout logic cannot determine whether the market is open, closed, or resolved. Effectively bricks the market. |
| `CONFIG` | Instance | `Config` struct (fees, limits, admin references) | Instance TTL | Contract loses fee configuration and operational limits; fee calculation and gating revert to defaults or panic. |
| `ADMIN` | Instance | `Address` | Instance TTL | Contract loses its admin; privileged operations (pause, config updates, upgrades) become unreachable. |
| `PENDING_ADMIN` | Instance | `Address` | Instance TTL | An in-flight admin transfer is lost; the pending admin can no longer accept. |
| `PAUSED` | Instance | `bool` | Instance TTL | Pause flag is lost; a paused contract silently resumes accepting operations. |
| `CONTRACT_METADATA` | Instance | `ContractMetadata` struct (name, version, description) | Instance TTL | Metadata (name/version) is lost; off-chain indexers and UIs lose contract identification. |

---

## `market` crate

| Key | Storage | Value type | TTL class | Consequence of eviction |
| --- | --- | --- | --- | --- |
| `BET` | Persistent | `Bet` struct (amount, side, token) | `MAX_TTL` | Individual bet is lost; the bettor cannot claim winnings or a refund for that position. |
| `BETTOR_LIST` | Persistent | `Vec<Address>` | `MAX_TTL` | The list of bettors is lost; iteration-based settlement and refund sweeps miss affected bettors. |
| `REFUND_RESERVE` | Persistent | `i128` | `MAX_TTL` | Reserved refund funds are lost from accounting; refunds may under-pay or the reserve may be double-counted. |
| `FEE_COLLECTED` | Persistent | `i128` | `MAX_TTL` | Collected fee total is lost; fee accounting and treasury sweeps under-report. |
| `CLAIMING` | Persistent | `bool` / claim marker | `CLAIM_WINDOW_LEDGERS` | Claim-in-progress marker is lost; a bettor may be able to claim twice or be blocked from claiming. |
| `PENDING_REPORTS` | Persistent | `Vec<Address>` / report set | `REPORT_TTL` | Pending reports are lost; dispute resolution cannot see outstanding reports. |
| `COOLDOWN_END` | Persistent | `u32` (ledger) | `CLAIM_WINDOW_LEDGERS` | Cooldown end ledger is lost; cooldown gating is bypassed or permanently stuck. |
| `COOLDOWN_END_TIMESTAMP` | Persistent | `u64` (timestamp) | `CLAIM_WINDOW_LEDGERS` | Timestamp-based cooldown is lost; time-gated actions lose their deadline. |
| `LP_TOTAL_SHARES` | Persistent | `i128` | `MAX_TTL` | Total LP shares are lost; share-price math divides by zero or misprices withdrawals. |
| `LP` | Persistent | `LpPosition` struct (shares, token) | `MAX_TTL` | Individual LP position is lost; the LP cannot withdraw their liquidity. |
| `LP_FEE_PER_SHARE` | Persistent | `i128` | `MAX_TTL` | Accumulated fee-per-share is lost; LP fee accrual resets and LPs lose earned fees. |
| `ALLOW_DRAW` | Persistent | `bool` | `MAX_TTL` | Draw-permission flag is lost; LP draw gating reverts to default. |
| `TOKEN` | Persistent | `Address` | `MAX_TTL` | The market's token address is lost; all transfers and balance checks fail. |
| `BET_TOKEN` | Persistent | `Address` | `MAX_TTL` | The bet token address is lost; betting and payout transfers fail. |
| `ACCUMULATED_FEES` | Persistent | `i128` | `MAX_TTL` | Accumulated fees are lost; treasury sweep under-collects. |
| `WITHDRAWAL_LIMIT` | Persistent | `i128` | `518_400` | Per-withdrawal limit is lost; limit enforcement reverts to default or is bypassed. |
| `DAILY_WITHDRAWN` | Persistent | `i128` | `518_400` | Rolling daily withdrawn counter is lost; daily cap can be bypassed by resetting the counter. |
| `DAILY_TOKEN_CAP` | Persistent | `i128` | `518_400` | Daily token cap is lost; cap enforcement reverts to default. |
| `WITHDRAWALS_PAUSED` | Persistent | `bool` | `518_400` | Withdrawal pause flag is lost; paused withdrawals silently resume. |
| `FEE_LOCK` | Persistent | `FeeLock` struct | `MAX_TTL` | Fee lock state is lost; locked fees may be released early or remain stuck. |
| `AUDIT_LOG` | Persistent | `Vec<AuditEntry>` | `MAX_TTL` | Audit trail entries are lost; historical auditability is broken. |
| `AUDIT_NEXT_ID` | Persistent | `u64` | `MAX_TTL` | Next audit ID is lost; new entries may reuse IDs and collide with existing log entries. |
| `FEE_TIERS` | Persistent | `Vec<FeeTier>` | `MAX_TTL` | Fee tier table is lost; tiered fee calculation falls back to defaults. |
| `FEE_DISTRIBUTION` | Persistent | `FeeDistribution` struct | `MAX_TTL` | Fee distribution split is lost; fee routing between treasury/LPs is miscomputed. |
| `MINIMUM_RESERVE` | Persistent | `i128` | `MAX_TTL` | Minimum reserve threshold is lost; reserve checks revert to default. |

---

## `treasury` crate

| Key | Storage | Value type | TTL class | Consequence of eviction |
| --- | --- | --- | --- | --- |
| `TREASURY` | Instance | `Address` | Instance TTL | Treasury address is lost; fee sweeps have no destination and funds may be stranded. |
| `ADMIN` | Instance | `Address` | Instance TTL | Treasury loses its admin; privileged treasury operations become unreachable. |
| `PENDING_ADMIN` | Instance | `Address` | Instance TTL | In-flight admin transfer is lost; pending admin cannot accept. |
| `PAUSED` | Instance | `bool` | Instance TTL | Pause flag is lost; a paused treasury silently resumes operations. |
| `CONFIG` | Instance | `Config` struct | Instance TTL | Treasury configuration is lost; limits and fee routing revert to defaults. |
| `FEE_COLLECTED` | Persistent | `i128` | `MAX_TTL` | Collected fee total is lost; treasury accounting under-reports. |
| `ACCUMULATED_FEES` | Persistent | `i128` | `MAX_TTL` | Accumulated fees are lost; sweep amounts are miscomputed. |
| `WITHDRAWAL_LIMIT` | Persistent | `i128` | `518_400` | Withdrawal limit is lost; limit enforcement reverts to default. |
| `DAILY_WITHDRAWN` | Persistent | `i128` | `518_400` | Daily withdrawn counter is lost; daily cap can be bypassed. |
| `DAILY_TOKEN_CAP` | Persistent | `i128` | `518_400` | Daily token cap is lost; cap enforcement reverts to default. |
| `WITHDRAWALS_PAUSED` | Persistent | `bool` | `518_400` | Withdrawal pause flag is lost; paused withdrawals silently resume. |
| `AUDIT_LOG` | Persistent | `Vec<AuditEntry>` | `MAX_TTL` | Audit trail is lost; treasury history is no longer auditable. |
| `AUDIT_NEXT_ID` | Persistent | `u64` | `MAX_TTL` | Next audit ID is lost; new entries may collide with existing IDs. |

---

## `market_factory` crate

| Key | Storage | Value type | TTL class | Consequence of eviction |
| --- | --- | --- | --- | --- |
| `FACTORY` | Instance | `Address` | Instance TTL | Factory address is lost; factory-linked operations cannot resolve their parent. |
| `ADMIN` | Instance | `Address` | Instance TTL | Factory loses its admin; market creation and config updates become unreachable. |
| `PENDING_ADMIN` | Instance | `Address` | Instance TTL | In-flight admin transfer is lost; pending admin cannot accept. |
| `PAUSED` | Instance | `bool` | Instance TTL | Pause flag is lost; a paused factory silently resumes creating markets. |
| `CONFIG` | Instance | `Config` struct | Instance TTL | Factory configuration is lost; creation parameters revert to defaults. |
| `APPROVED_MARKETS` | Persistent | `Vec<Address>` / set | `MAX_TTL` | Approved market registry is lost; previously approved markets are no longer recognized. |
| `CONTRACT_METADATA` | Instance | `ContractMetadata` struct | Instance TTL | Metadata is lost; off-chain indexers lose factory identification. |

---

## TTL extension and eviction risk

Soroban entries expire when their TTL (measured in ledgers) reaches zero. Expired entries are treated as absent on the next read, and their data is permanently discarded.

- **Instance storage** shares a single TTL with the contract instance. Extending the instance TTL (via `extend_ttl` on the instance) keeps all instance keys alive together. If the instance expires, every instance key listed above is lost at once — including `ADMIN`, `STATE`, and `CONFIG` — which is catastrophic for the contract.
- **Persistent storage** entries each carry their own TTL. They must be extended explicitly, typically on every write and on read paths that need to keep the entry alive. The TTL classes above indicate the target TTL used by the extension helpers:
  - `MAX_TTL` — long-lived data (bets, LP positions, audit logs, configuration tables) extended to the maximum allowed TTL.
  - `CLAIM_WINDOW_LEDGERS` — data that only needs to survive the claim window after resolution (claim markers, cooldowns).
  - `REPORT_TTL` — data that only needs to survive the reporting/dispute window (pending reports).
  - `518_400` — rolling operational counters and pause flags (~30 days) that are refreshed as activity occurs.

**Eviction risk summary:**

- Losing an **instance** key is the highest-severity failure: `ADMIN`, `STATE`, and `CONFIG` are all instance-scoped, and their loss can brick a contract or hand control to defaults.
- Losing a **persistent** key is scoped to that entry, but the consequences range from lost user funds (`BET`, `LP`, `REFUND_RESERVE`) to lost auditability (`AUDIT_LOG`, `AUDIT_NEXT_ID`) to bypassed safety controls (`WITHDRAWALS_PAUSED`, `DAILY_WITHDRAWN`, `PAUSED`-adjacent flags).
- Any code path that reads a persistent key without extending its TTL is a latent eviction bug. Extension helpers should be called on both write and read paths for keys whose loss is unacceptable.

When adding a new storage key, add it to this document with its storage type, value type, TTL class, and eviction consequence.