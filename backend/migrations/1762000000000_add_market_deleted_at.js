/* eslint-disable camelcase */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn('markets', 'deleted_at', { type: 'timestamptz' });
};

exports.down = (pgm) => {
  pgm.dropColumn('markets', 'deleted_at');
};
