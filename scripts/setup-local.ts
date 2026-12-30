import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Generates local-only secrets for the Compose demo. The directory is ignored by Git and no secret is printed. */
const directory = process.env.SECRETS_DIR ?? '.secrets';
const files = ['backend.env', 'gateway.env', 'client.env'].map((name) => join(directory, name));
if (files.some((file) => existsSync(file))) {
  console.log('Local secrets already exist; nothing was changed.');
  process.exit(0);
}

const secret = () => randomBytes(32).toString('hex');
const serviceCredential = secret();
const [writerA, readerA, writerB] = [secret(), secret(), secret()];
const tokens = [
  { token: writerA, sub: 'designer-a', scopes: ['catalog:read', 'projects:write'] },
  { token: readerA, sub: 'designer-a', scopes: ['catalog:read'] },
  { token: writerB, sub: 'designer-b', scopes: ['catalog:read', 'projects:write'] },
];
const contents = [
  [`SERVICE_CREDENTIAL=${serviceCredential}`, `CURSOR_SECRET=${secret()}`],
  [
    `SERVICE_CREDENTIAL=${serviceCredential}`,
    `LOCAL_TOKENS=${Buffer.from(JSON.stringify(tokens)).toString('base64url')}`,
  ],
  [`TOKEN_WRITER_A=${writerA}`, `TOKEN_READER_A=${readerA}`, `TOKEN_WRITER_B=${writerB}`],
];

mkdirSync(directory, { recursive: true });
files.forEach((file, i) => writeFileSync(file, `${contents[i]?.join('\n')}\n`, { mode: 0o600, flag: 'wx' }));
console.log('Local secrets generated. Do not commit or share them.');
