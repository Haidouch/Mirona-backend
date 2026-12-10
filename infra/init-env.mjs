// Creates the local env files, printing no secret:
//  1. infra/.env from infra/.env.example, every <generate> replaced with a new random secret
//  2. backend/<service>/.env from its .env.example (for `npm run dev`), ${VAR} filled from infra/.env
// A file that already exists keeps its values: only the keys added to its example since then are appended
// (a new secret is generated for them), so it is safe to run again after an update.
// Usage: node infra/init-env.mjs
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const infra = dirname(fileURLToPath(import.meta.url));
const backend = join(infra, '..', 'backend');

const secretFor = (key) => {
  if (key === 'JWT_PRIVATE_KEY') {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return privateKey.export({ type: 'pkcs8', format: 'pem' }).trim().replace(/\n/g, '\\n');
  }
  if (key === 'MFA_ENCRYPTION_KEY') return randomBytes(32).toString('base64');
  // hex: safe inside database and broker URLs
  return randomBytes(24).toString('hex');
};

const KEY_LINE = /^([A-Z0-9_]+)=(.*)$/;
const keysOf = (content) =>
  new Set(
    content
      .split(/\r?\n/)
      .map((line) => KEY_LINE.exec(line)?.[1])
      .filter(Boolean),
  );

// Brings an existing env file up to date with its example: appends the missing lines, made by `fill`.
function appendMissing(target, example, fill, label) {
  const current = readFileSync(target, 'utf8');
  const present = keysOf(current);
  const missing = readFileSync(example, 'utf8')
    .split(/\r?\n/)
    .filter((line) => {
      const key = KEY_LINE.exec(line)?.[1];
      return key && !present.has(key);
    });
  if (missing.length === 0) {
    console.log(`${label} exists, up to date`);
    return [];
  }
  const keys = missing.map((line) => KEY_LINE.exec(line)[1]);
  const separator = current.endsWith('\n') ? '' : '\n';
  appendFileSync(target, `${separator}\n# added by init-env.mjs\n${missing.map(fill).join('\n')}\n`);
  console.log(`${label} exists, added: ${keys.join(', ')}`);
  return keys;
}

const generateLine = (line) =>
  line.replace(/^([A-Z0-9_]+)=<generate>$/, (_, key) => `${key}=${secretFor(key)}`);

const infraEnv = join(infra, '.env');
const infraExample = join(infra, '.env.example');
if (existsSync(infraEnv)) {
  appendMissing(infraEnv, infraExample, generateLine, 'infra/.env');
} else {
  const generated = [];
  const content = readFileSync(infraExample, 'utf8').replace(/^([A-Z0-9_]+)=<generate>$/gm, (_, key) => {
    generated.push(key);
    return `${key}=${secretFor(key)}`;
  });
  writeFileSync(infraEnv, content, { mode: 0o600 });
  console.log(`infra/.env created; generated: ${generated.join(', ')}`);
  console.log('  the first admin password is SEED_ADMIN_PASSWORD in infra/.env');
}

const values = Object.fromEntries(
  readFileSync(infraEnv, 'utf8')
    .split(/\r?\n/)
    .filter((line) => KEY_LINE.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
);
const fillFromInfra = (text) => text.replace(/\$\{([A-Z0-9_]+)\}/g, (_, key) => values[key] ?? '');

for (const service of readdirSync(backend).filter((name) => name.endsWith('-service'))) {
  const example = join(backend, service, '.env.example');
  const target = join(backend, service, '.env');
  if (!existsSync(example)) continue;
  if (existsSync(target)) {
    appendMissing(target, example, fillFromInfra, `backend/${service}/.env`);
    continue;
  }
  writeFileSync(target, fillFromInfra(readFileSync(example, 'utf8')), { mode: 0o600 });
  console.log(`backend/${service}/.env created`);
}
