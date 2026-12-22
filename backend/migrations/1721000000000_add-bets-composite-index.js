/* eslint-disable camelcase */

exports.shorthands = undefined;

// CREATE INDEX CONCURRENTLY cannot run inside a transaction
exports.noTransaction = true;

exports.up = (pgm) => {
  // Add composite index on (market_id, claimed) for optimizing unclaimed bets queries
  // Built concurrently so the bets table is not locked for writes during the build
  pgm.createIndex('bets', ['market_id', 'claimed'], {
    name: 'bets_market_id_claimed_idx',
    concurrently: true,
  });
};

exports.down = (pgm) => {
  pgm.dropIndex('bets', ['market_id', 'claimed'], {
    name: 'bets_market_id_claimed_idx',
    concurrently: true,
  });
};
