import fs from 'fs';
import path from 'path';

/**
 * Every migration must be reversible: `npm run migrate:down` relies on each
 * file exporting both `up` and `down`. A missing `down` makes rollback of
 * that schema change impossible (see issue #1313).
 *
 * Loading the files only defines functions; no database is touched.
 */
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');

const migrationFiles = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.js'))
  .sort();

describe('database migrations', () => {
  it('finds migration files to check', () => {
    expect(migrationFiles.length).toBeGreaterThan(0);
  });

  it.each(migrationFiles)('%s exports both up and down functions', (file) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const migration = require(path.join(MIGRATIONS_DIR, file));

    expect(typeof migration.up).toBe('function');
    expect(typeof migration.down).toBe('function');
  });

  it('1760200000000_create-user-notification-settings.js drops the table it creates', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const migration = require(
      path.join(MIGRATIONS_DIR, '1760200000000_create-user-notification-settings.js')
    );
    const pgm = {
      createTable: jest.fn(),
      dropTable: jest.fn(),
      func: jest.fn((sql: string) => sql),
    };

    migration.up(pgm);
    migration.down(pgm);

    expect(pgm.createTable).toHaveBeenCalledWith('user_notification_settings', expect.any(Object));
    expect(pgm.dropTable).toHaveBeenCalledWith('user_notification_settings');
  });
});
