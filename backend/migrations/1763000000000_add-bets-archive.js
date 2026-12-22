/**
 * Migration: add bets_archive table
 *
 * Issue #1318 [#120] Archive settled bets older than 12 months into a `bets_archive` table.
 *
 * Creates `bets_archive` with the same columns as `bets` plus an `archived_at`
 * timestamp, and indexes to support lookups by placement/settlement time and market.
 */

exports.up = (pgm) => {
  pgm.createTable('bets_archive', {
    id: {
      type: 'uuid',
      primaryKey: true,
    },
    user_id: {
      type: 'uuid',
      notNull: true,
    },
    market_id: {
      type: 'uuid',
      notNull: true,
    },
    outcome: {
      type: 'varchar(16)',
      notNull: true,
    },
    amount: {
      type: 'numeric(20, 8)',
      notNull: true,
    },
    odds: {
      type: 'numeric(12, 6)',
    },
    status: {
      type: 'varchar(16)',
      notNull: true,
    },
    payout: {
      type: 'numeric(20, 8)',
    },
    placed_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
    settled_at: {
      type: 'timestamptz',
    },
    archived_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('NOW()'),
    },
  });

  pgm.createIndex('bets_archive', 'placed_at', {
    name: 'bets_archive_placed_at_idx',
  });

  pgm.createIndex('bets_archive', 'settled_at', {
    name: 'bets_archive_settled_at_idx',
  });

  pgm.createIndex('bets_archive', 'market_id', {
    name: 'bets_archive_market_id_idx',
  });
};

exports.down = (pgm) => {
  pgm.dropTable('bets_archive');
};