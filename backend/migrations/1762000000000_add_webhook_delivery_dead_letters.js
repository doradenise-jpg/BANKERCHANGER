/* eslint-disable camelcase */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.createTable('webhook_delivery_dead_letters', {
    id: { type: 'bigserial', primaryKey: true },
    delivery_id: {
      type: 'bigint',
      notNull: true,
      references: 'webhook_deliveries(id)',
    },
    webhook_id: { type: 'text', notNull: true },
    event_type: { type: 'text', notNull: true },
    payload: { type: 'jsonb', notNull: true },
    attempt_count: { type: 'integer', notNull: true },
    last_error_response_code: { type: 'integer' },
    last_error: { type: 'text', notNull: true },
    failed_at: { type: 'timestamptz', notNull: true, default: pgm.func('NOW()') },
  });
  pgm.createIndex('webhook_delivery_dead_letters', 'delivery_id');
};

exports.down = (pgm) => {
  pgm.dropTable('webhook_delivery_dead_letters');
};
