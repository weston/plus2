import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordedResults1783180000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    if (!await runner.hasColumn('ghost_races', 'abandoned')) {
      await runner.query('ALTER TABLE ghost_races ADD COLUMN abandoned boolean NOT NULL DEFAULT false');
    }
    if (!await runner.hasColumn('ghost_races', 'credited_set')) {
      await runner.query('ALTER TABLE ghost_races ADD COLUMN credited_set varchar(64)');
    }
    await runner.query('CREATE UNIQUE INDEX IF NOT EXISTS "UQ_ghost_racer_set" ON ghost_races (racer_id, credited_set)');
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX IF EXISTS "UQ_ghost_racer_set"');
    await runner.query('ALTER TABLE ghost_races DROP COLUMN credited_set');
    await runner.query('ALTER TABLE ghost_races DROP COLUMN abandoned');
  }
}
