exports.up = (pgm) => {
  pgm.addColumn('markets', {
    resolution_odds: { type: 'jsonb' },
  });

  pgm.sql(`
    UPDATE markets
    SET resolution_odds = jsonb_build_object(
      'odds_a', CASE WHEN total_pool = 0 THEN 3333 ELSE FLOOR(pool_a * 10000 / total_pool)::integer END,
      'odds_b', CASE WHEN total_pool = 0 THEN 3333 ELSE FLOOR(pool_b * 10000 / total_pool)::integer END,
      'odds_draw', CASE WHEN total_pool = 0 THEN 3333 ELSE FLOOR(pool_draw * 10000 / total_pool)::integer END
    )
    WHERE status = 'resolved';

    CREATE FUNCTION freeze_market_resolution_odds() RETURNS trigger AS $$
    BEGIN
      IF NEW.status = 'resolved'
         AND (OLD.status IS DISTINCT FROM 'resolved' OR NEW.resolution_odds IS NULL) THEN
        NEW.resolution_odds := jsonb_build_object(
          'odds_a', CASE WHEN NEW.total_pool = 0 THEN 3333 ELSE FLOOR(NEW.pool_a * 10000 / NEW.total_pool)::integer END,
          'odds_b', CASE WHEN NEW.total_pool = 0 THEN 3333 ELSE FLOOR(NEW.pool_b * 10000 / NEW.total_pool)::integer END,
          'odds_draw', CASE WHEN NEW.total_pool = 0 THEN 3333 ELSE FLOOR(NEW.pool_draw * 10000 / NEW.total_pool)::integer END
        );
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER freeze_market_resolution_odds
      BEFORE UPDATE OF status ON markets
      FOR EACH ROW
      EXECUTE FUNCTION freeze_market_resolution_odds();
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS freeze_market_resolution_odds ON markets;
    DROP FUNCTION IF EXISTS freeze_market_resolution_odds();
  `);
  pgm.dropColumn('markets', 'resolution_odds');
};
