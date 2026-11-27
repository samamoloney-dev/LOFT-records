// Where the tests keep their data - and a hard safety lock around it.
//
// The tests WIPE tables between runs. They must therefore never be able to reach
// a real database, so the settings come only from .env.test (replacing anything
// already set on the computer, such as a live DATABASE_URL left in the shell),
// and anything that is not a database on this machine whose name ends in
// "_test" is refused outright.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));

export function testDatabaseSettings() {
  const settings = dotenv.parse(fs.readFileSync(path.join(here, '..', '.env.test')));
  const url = new URL(settings.DATABASE_URL);
  const database = url.pathname.slice(1);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || !database.endsWith('_test')) {
    throw new Error(`Refusing to run tests: "${url.hostname}/${database}" is not a local test database. Tests erase data.`);
  }
  for (const [key, value] of Object.entries(settings)) process.env[key] = value;
  // The live server runs on UTC, which decides how stored dates are read back.
  // Tests run the same way whatever this computer's own time zone is.
  process.env.TZ = 'UTC';
  // Uploads must never go to real file storage from a test run.
  // Set to empty rather than removed: the server's own start-up reads any local
  // .env file and fills in settings that are missing, but leaves existing ones.
  for (const key of ['S3_BUCKET', 'AWS_BUCKET_NAME', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) process.env[key] = '';
  return {
    url: settings.DATABASE_URL,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
  };
}
