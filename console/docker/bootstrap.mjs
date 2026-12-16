// First start of a console container: make the secrets it needs, once, under <data dir>/keys (0700 directory, 0600 files).
// Values given in the environment win and are not written. Nothing secret is ever printed.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

const data = process.env.CONSOLE_DATA_DIR || '/data';
const keys = join(data, 'keys');
mkdirSync(keys, { recursive: true, mode: 0o700 });
chmodSync(keys, 0o700);
mkdirSync(process.env.LABAGENT_HOME || join(data, '.labagent'), { recursive: true, mode: 0o700 });

const put = (name, value) => { writeFileSync(join(keys, name), value, { mode: 0o600, flag: 'wx' }); };
const missing = name => !existsSync(join(keys, name));

if (!process.env.JWT_SECRET && missing('jwt_secret')) put('jwt_secret', randomBytes(48).toString('base64url'));

if (!process.env.CREDENTIALS_PRIVATE_KEY && missing('credentials_private.pem')) {
  // Lab passwords and notebook tokens are stored encrypted with this pair. Losing the private key loses every stored login: back up /data.
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  put('credentials_private.pem', privateKey);
  put('credentials_public.pem', publicKey);
}

if (!process.env.CONSOLE_ADMIN_PASSWORD && missing('admin_password')) {
  put('admin_password', randomBytes(18).toString('base64url'));
  console.log('labagent console: made an admin password. Read it with: docker compose exec console cat /data/keys/admin_password');
}
