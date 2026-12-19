/* eslint-disable camelcase */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable('user_market_favorites', {
    user_id: { type: 'text', notNull: true, references: 'users(id)', onDelete: 'CASCADE' },
    market_id: { type: 'text', notNull: true, references: 'markets(market_id)', onDelete: 'CASCADE' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });
  pgm.addConstraint('user_market_favorites', 'user_market_favorites_pkey', {
    primaryKey: ['user_id', 'market_id'],
  });
  pgm.createIndex('user_market_favorites', 'market_id', {
    name: 'user_market_favorites_market_id_idx',
  });
};

exports.down = (pgm) => {
  pgm.dropTable('user_market_favorites');
};
