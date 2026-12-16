import { defineConfig } from '@playwright/test';
import { generateKeyPairSync } from 'crypto';
import { execSync } from 'child_process';
import { rmSync, mkdirSync, writeFileSync } from 'fs';
import path from 'path';

const PORT = 3920;
const STATE = path.resolve('.e2e-state');
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

// Fresh data directory for every run: schema, then the lab list from a fixture catalog (no cloud, no labagent install needed).
// The server runs the real worker and sweep (CONSOLE_DATA_DIR is set) with tests/e2e/fake-labagent.mjs as labagent.
// Playwright loads this file again in every worker, so the setup runs only in the first (main) process.
const DB = path.join(STATE, 'console.sqlite');
if (!process.env.E2E_PREPARED) {
  rmSync(STATE, { recursive: true, force: true });
  mkdirSync(STATE, { recursive: true });
  mkdirSync('.data', { recursive: true });
  execSync('npx tsx scripts/labs-sql.ts < tests/e2e/catalog.json > .data/e2e-labs.sql', { stdio: 'inherit', shell: '/bin/sh' });
  execSync('npx tsx scripts/apply-sql.ts .data/e2e-labs.sql', { stdio: 'ignore', env: { ...process.env, CONSOLE_DB_PATH: DB } });
  writeFileSync('.data/e2e-public.pem', publicKey);
  process.env.E2E_PREPARED = '1';
}

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  webServer: {
    command: `npx next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0123456789',
      DEV_LOGIN_EMAIL: 'e2e@example.com',
      CONSOLE_DATA_DIR: STATE,
      CONSOLE_DB_PATH: DB,
      CONSOLE_ADMIN_EMAILS: 'admin@example.com',
      CONSOLE_ADMIN_PASSWORD: 'e2e-admin-password-0123456789',
      PUBLIC_URL: `http://localhost:${PORT}`,
      LABAGENT_BIN: path.resolve('tests/e2e/fake-labagent.mjs'),
      CREDENTIALS_PUBLIC_KEY: publicKey,
      CREDENTIALS_PRIVATE_KEY: privateKey,
    },
  },
});
