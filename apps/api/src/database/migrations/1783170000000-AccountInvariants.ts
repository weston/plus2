import { MigrationInterface, QueryRunner } from 'typeorm';

// Preserve existing accounts and moderation records. Ambiguous identities or
// report duplicates require an owner's review before a uniqueness constraint
// can be added. All of the migration runs in the default migration transaction.
export class AccountInvariants1783170000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    for (const [label, query] of [
      ['usernames', 'SELECT 1 FROM users GROUP BY LOWER(username)'],
      ['match reports', 'SELECT 1 FROM reports WHERE match_id IS NOT NULL GROUP BY reporter_id, match_id'],
      ['ghost reports', 'SELECT 1 FROM reports WHERE ghost_session_id IS NOT NULL GROUP BY reporter_id, ghost_session_id'],
    ]) {
      if ((await runner.query(query + ' HAVING COUNT(*) > 1 LIMIT 1')).length) {
        throw new Error('Resolve duplicate ' + label + ' before upgrading. No records were removed.');
      }
    }
    // Keep the most recently activated profile, retaining all custom bindings.
    await runner.query(
      `UPDATE keybinding_profiles SET is_active = false WHERE id IN (
         SELECT id FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC, id) AS priority
           FROM keybinding_profiles WHERE is_active = true
         ) AS active WHERE priority > 1
       )`,
    );
    const pg = runner.connection.options.type === 'postgres';
    const username = pg ? 'LOWER(username)' : 'username COLLATE NOCASE';
    await runner.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower ON users (' + username + ')');
    await runner.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_profile_active ON keybinding_profiles (user_id) WHERE is_active = true');
    await runner.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_match ON reports (reporter_id, match_id)');
    await runner.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_ghost ON reports (reporter_id, ghost_session_id)');

    // The profile rating is the peak among played events, even after a loss.
    await runner.query(
      `UPDATE users SET mmr = COALESCE((
         SELECT MAX(s.mmr) FROM user_puzzle_stats s
         WHERE s.user_id = users.id AND s.games_played > 0
       ), mmr)`,
    );
    for (const table of ['users', 'user_puzzle_stats']) {
      if (pg) await runner.query(`ALTER TABLE ` + table + ` ALTER COLUMN league SET DEFAULT 'silver'`);
      await runner.query(
        'UPDATE ' + table + ` SET league = CASE
          WHEN mmr >= 2400 THEN 'grandmaster' WHEN mmr >= 2100 THEN 'master'
          WHEN mmr >= 1800 THEN 'diamond' WHEN mmr >= 1500 THEN 'platinum'
          WHEN mmr >= 1200 THEN 'gold' WHEN mmr >= 900 THEN 'silver' ELSE 'bronze' END`,
      );
    }
  }

  async down(runner: QueryRunner): Promise<void> {
    for (const name of ['uq_users_username_lower', 'uq_profile_active', 'uq_reports_match', 'uq_reports_ghost']) {
      await runner.query('DROP INDEX IF EXISTS ' + name);
    }
    if (runner.connection.options.type === 'postgres') {
      for (const table of ['users', 'user_puzzle_stats']) {
        await runner.query('ALTER TABLE ' + table + ` ALTER COLUMN league SET DEFAULT 'bronze'`);
      }
    }
    // Leave corrected ratings and profile selections intact.
  }
}
