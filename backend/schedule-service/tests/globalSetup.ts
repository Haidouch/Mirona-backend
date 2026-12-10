import { execSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '../src/db';

// creates an empty database for this run, applies the migrations (non-destructive), drops it afterwards
export default async function setup(): Promise<() => Promise<void>> {
  const server = process.env.TEST_PG_SERVER as string;
  const database = process.env.TEST_PG_DB as string;
  const admin = new PrismaClient({ datasourceUrl: `${server}/postgres` });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: `${server}/${database}` },
    stdio: 'pipe',
  });
  return async () => {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$disconnect();
  };
}
