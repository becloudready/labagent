// Apply a SQL file to the console's SQLite database (CONSOLE_DB_PATH or CONSOLE_DATA_DIR, as the app does). Creates the schema first.
//   npx tsx scripts/apply-sql.ts .data/people.sql
import { readFileSync } from 'fs';
import { execScript, initializeDb } from '../lib/localdb';

const file = process.argv[2];
if (!file) { process.stderr.write('usage: tsx scripts/apply-sql.ts FILE.sql\n'); process.exit(2); }
initializeDb();
execScript(readFileSync(file, 'utf-8'));
process.stderr.write(`applied ${file}\n`);
