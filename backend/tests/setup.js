import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { beforeEach } from 'vitest';
import { testDatabaseSettings } from './testDatabase.js';

// Must run before anything connects: points at the local test database only.
testDatabaseSettings();

const { default: pool } = await import('../db/pool.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(__dirname, '..', 'db', 'migrations');

// Builds the database as a deployment does (db/migrate.js): every migration in
// order, each in its own transaction, recorded as applied.
async function migrate() {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const { rows } = await pool.query('SELECT name FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.name));
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
}

let migrated = false;

beforeEach(async () => {
  if (!migrated) {
    await migrate();
    migrated = true;
  }
  // Every test starts with no people or records. CASCADE also empties whatever
  // hangs off these; the lists that migrations fill (competency types, form
  // items and so on) are left in place.
  await pool.query('TRUNCATE TABLE audit_log, checks, trainees, crew_members, users, syllabus_items, ground_school_items RESTART IDENTITY CASCADE');
});
