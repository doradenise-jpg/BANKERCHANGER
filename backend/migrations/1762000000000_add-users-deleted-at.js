/* eslint-disable camelcase */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn('users', {
    deleted_at: { type: 'timestamptz' },
  });

  pgm.sql(`CREATE OR REPLACE VIEW active_users AS
    SELECT * FROM users WHERE deleted_at IS NULL`);
};

exports.down = (pgm) => {
  pgm.sql('DROP VIEW IF EXISTS active_users');
  pgm.dropColumn('users', 'deleted_at');
};
