// labagent instance kinds --json | npx tsx scripts/labs-sql.ts > .data/labs.sql
import { readFileSync } from 'fs';
import { parseCatalog, toSqlScript } from '../lib/labs-sync';

process.stdout.write(toSqlScript(parseCatalog(readFileSync(0, 'utf-8'))));
