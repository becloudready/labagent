// Prints idempotent SQL for a believable set of people (lib/demo-people.ts), with Alex Morgan as the super admin. Emails are on a made-up domain.
// Local: npm run seed:people. To sign in as Alex put alex.morgan@labagent.test in CONSOLE_ADMIN_EMAILS (the email file deploy-dev.sh reads).
import { peopleSql } from '../lib/demo-people';

console.log(peopleSql());
