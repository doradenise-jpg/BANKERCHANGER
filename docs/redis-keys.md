# Redis Key Namespace and TTL Policy

This document is the central registry of every Redis key pattern created by the
backend and the indexer. It records the key pattern, its purpose, its TTL, and
the service that owns it.

> **Note:** This is a documentation-only registry. If you add, rename, or remove
a Redis key in the backend or indexer, update this file in the same change.

## Conventions

- Keys are namespaced with a colon-separated prefix (`<domain>:<entity>:<id>`).
- A TTL of `none` means the key persists until it is explicitly deleted.
- TTLs are expressed in seconds unless noted otherwise.
- The **Owner** column identifies the service responsible for creating and
  managing the key. Other services must treat keys they do not own as read-only.

## Key Registry

| Key pattern | Purpose | TTL | Owner |
| --- | --- | --- | --- |
| `cache:<entity>:<id>` | Cached entity payloads used to avoid repeated database reads. | 300s (5 min) | backend |
| `cache:<entity>:list:<query-hash>` | Cached list/query results keyed by a hash of the query parameters. | 60s (1 min) | backend |
| `session:<session-id>` | Active user session data. | 86400s (24 h) | backend |
| `rate-limit:<scope>:<identifier>` | Sliding-window rate-limit counters per scope and client identifier. | 60s (1 min) | backend |
| `lock:<resource>` | Short-lived distributed locks to prevent concurrent processing of the same resource. | 30s | backend |
| `indexer:cursor:<chain>` | Last processed block/cursor position for a chain. | none | indexer |
| `indexer:job:<job-id>` | State of an in-flight indexing job. | 3600s (1 h) | indexer |
| `indexer:dedupe:<event-id>` | Deduplication marker for already-processed events. | 604800s (7 d) | indexer |
| `indexer:progress:<chain>` | Progress/heartbeat information for the indexer per chain. | 120s (2 min) | indexer |

## TTL Policy

- **Ephemeral caches** (`cache:*`) must always set a TTL so stale data cannot
  accumulate indefinitely.
- **Sessions** (`session:*`) expire after 24 hours of inactivity and are
  refreshed on access.
- **Rate-limit counters** (`rate-limit:*`) use a TTL equal to their window so
  counters reset automatically.
- **Locks** (`lock:*`) use a short TTL to guarantee release if the holder
  crashes.
- **Indexer cursors** (`indexer:cursor:*`) intentionally have no TTL; they must
  survive restarts so indexing resumes from the correct position.
- **Indexer dedupe markers** (`indexer:dedupe:*`) retain a 7-day window to guard
  against reprocessing recent events.

## Ownership Rules

- The **backend** owns all `cache:*`, `session:*`, `rate-limit:*`, and `lock:*`
  keys.
- The **indexer** owns all `indexer:*` keys.
- Services must not write to keys owned by another service. Cross-service reads
  should go through the owning service's API where possible.
