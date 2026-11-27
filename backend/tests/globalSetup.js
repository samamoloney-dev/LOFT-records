// Starts a temporary, throw-away PostgreSQL (the same major version as the live
// one) for the test run and deletes it afterwards, so nothing needs installing.
// Its files live in the computer's temp folder, outside the project.
import fs from 'fs';
import os from 'os';
import path from 'path';
import EmbeddedPostgres from 'embedded-postgres';
import { testDatabaseSettings } from './testDatabase.js';

export default async function setup() {
  const settings = testDatabaseSettings();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fss-test-db-'));
  const server = new EmbeddedPostgres({
    databaseDir: path.join(folder, 'data'),
    user: settings.user,
    password: settings.password,
    port: settings.port,
    persistent: false,
    // UTF-8 explicitly: Windows would otherwise pick an encoding that cannot
    // hold some of the characters in the migration files.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  await server.createDatabase(settings.database);

  return async () => {
    await server.stop();
    fs.rmSync(folder, { recursive: true, force: true });
  };
}
