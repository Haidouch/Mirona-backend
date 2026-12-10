// Starts the six services on this machine with hot reload, like `npm run dev` in each, in one terminal.
// Each line of output is prefixed with its service. Ctrl+C stops them all.
// Needs the infrastructure first: npm run docker:infra
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const backend = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend');
const tsx = fileURLToPath(import.meta.resolve('tsx/cli'));
const services = ['auth', 'profile', 'schedule', 'booking', 'payment', 'search'];
const colors = [36, 32, 33, 35, 34, 31];
const width = Math.max(...services.map((name) => name.length));

const children = services.map((name, index) => {
  const child = spawn(process.execPath, [tsx, 'watch', '--env-file-if-exists=.env', 'src/server.ts'], {
    cwd: join(backend, `${name}-service`),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `\x1b[${colors[index]}m${name.padEnd(width)}\x1b[0m |`;
  const print = (text) => process.stdout.write(`${prefix} ${text}\n`);
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', print);
  }
  child.on('exit', (code) => print(`exited (${code ?? 'stopped'})`));
  return child;
});

const stop = () => {
  for (const child of children) child.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
