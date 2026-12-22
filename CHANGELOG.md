# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Versioning Policy

### Semantic Versioning

Releases follow [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) using `MAJOR.MINOR.PATCH`:

- **MAJOR** — incompatible or breaking changes to public APIs, on-chain contract interfaces, database schemas, or configuration formats that require coordinated upgrades.
- **MINOR** — backwards-compatible new functionality (new endpoints, new contract view functions, new optional fields or filters).
- **PATCH** — backwards-compatible bug fixes, security patches, documentation updates, and internal refactors that do not change public behaviour.

While the project is pre-1.0 (`0.x.y`), breaking changes may be released in a MINOR bump and must be called out explicitly under `Changed` or `Removed`.

### Keep a Changelog convention

Every release is documented in this file using the [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) format:

- Entries are grouped under the standard headings, in this order: `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`.
- Each entry is a single line describing the change from the user's perspective, ending with the relevant issue or PR reference in parentheses, e.g. `(#123)`.
- Only include headings that have entries; delete empty headings when cutting a release.
- Newest releases appear at the top, below `[Unreleased]`.

### Adding entries in pull requests

- Add your entry under the `## [Unreleased]` section in the appropriate subsection (`Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, or `Security`).
- Create the subsection if it does not exist yet, keeping the heading order listed above.
- Do not edit released version sections or the compare links at the bottom of this file in a feature PR.

### Cutting a release

1. Move the entries under `## [Unreleased]` into a new `## [X.Y.Z] - YYYY-MM-DD` heading placed directly below `[Unreleased]`, choosing `X.Y.Z` according to the Semantic Versioning rules above.
2. Leave an empty `[Unreleased]` template (with the standard subsections) at the top for the next cycle.
3. Update the compare links at the bottom of this file: point `[Unreleased]` at the new tag (`compare/vX.Y.Z...HEAD`) and add a link for the new version (`compare/vPREV...vX.Y.Z`, or `releases/tag/vX.Y.Z` for the first release).
4. Tag the release commit as `vX.Y.Z` and publish the GitHub release using the new section's contents.

## [Unreleased]

### Added
- SHA-256 checksum generation in `backup-db.sh` and mandatory checksum verification in `restore-db.sh` before any restore operation (#958, #117)
- `Market::get_bet()` — view function returning a bettor's position (#716)
- `MarketFactory::get_open_market_ids()` — efficient open market filtering (#717)
- `Market::upgrade()` — admin-only WASM upgrade mechanism (#718)
- `create_market()` fee_bps override per market, capped at 1000 bps (#719)

### Changed

### Deprecated

### Removed

### Fixed
- Wallet fallback and connection validation hardened for Freighter/Albedo flows (#850)
- Create-market scheduling validation now rejects invalid or expired ISO timestamps before building transactions (#851)
- Governance proposal listing now uses bounded pagination and validated query params (#852)
- Indexer database lifecycle guarded with a lazy singleton to prevent pool exhaustion during tests (#853)

### Security

## [0.4.0] - 2026-06-01

### Added
- `MarketService.getMarketById(market_id)` — single market lookup with Redis 10-second TTL caching (#727)
- `MarketService.getMarkets(filters, pagination)` — paginated listing with `fighter`, `status`, `weight_class`, `dateFrom`, `dateTo` filters (#726)
- Drizzle ORM integration with full schema: `markets`, `bets`, `blockchain_events`, `oracle_reports`, `notification_jobs`, `indexer_checkpoints` (#725)
- Live odds calculation: `odds_x = (pool_x * 10000) / total_pool` with on-chain fallback when DB data is stale (#727)
- `GET /api/markets` and `GET /api/markets/:market_id` REST endpoints (#726, #727)

### Changed
- `MarketService` — enhanced filters, cache invalidation via `invalidateMarketCache(market_id)` (#726, #727)
- `MarketController` — updated Zod validation schema and request handler (#726, #727)

## [0.3.0] - 2026-05-01

### Added
- Express server with TypeScript strict mode and hot reload via `ts-node-dev` (#724)
- PostgreSQL schema setup with Drizzle ORM and `npm run migrate` tooling (#725)
- `backend/src/services/MarketService.ts` — initial service skeleton (#726)

### Fixed
- Foreign key constraint on `bets → markets` enforced at schema level
- Unique indexes on `market_id` and `tx_hash` to prevent duplicate inserts

## [0.2.0] - 2026-04-01

### Added
- Soroban smart contracts: `Market` and `MarketFactory`
- Oracle reporting and dispute resolution flow
- Blockchain event indexer with checkpoint tracking

### Changed
- Switched from raw SQL to parameterized queries across all DB adapters

## [0.1.0] - 2026-03-01

### Added
- Initial monorepo scaffold: `backend/`, `frontend/`, `contracts/`, `indexer/`
- Docker Compose configuration for local development and CI
- `.env.example` with all required environment variables documented
- `SECURITY.md` with responsible disclosure policy

[Unreleased]: https://github.com/doradenise-jpg/BANKERCHANGER/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/doradenise-jpg/BANKERCHANGER/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/doradenise-jpg/BANKERCHANGER/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/doradenise-jpg/BANKERCHANGER/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/doradenise-jpg/BANKERCHANGER/releases/tag/v0.1.0
