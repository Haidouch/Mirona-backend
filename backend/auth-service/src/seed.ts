import { loadEnv } from './config/env';
import { createDeps } from './container';
import { createUser, isFirstAdminMissing } from './application/admin';

// Creates the first admin from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (sign-up can't create admins).
// Does nothing once an admin exists, so it's safe on every deploy.
async function main(): Promise<void> {
  const env = loadEnv();
  const deps = createDeps(env);
  const email = process.env.SEED_ADMIN_EMAIL;
  const password = process.env.SEED_ADMIN_PASSWORD;
  try {
    if (!email || !password) {
      deps.logger.info('SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set, no admin created');
      return;
    }
    if (!(await isFirstAdminMissing(deps))) {
      deps.logger.info('an admin already exists, nothing to do');
      return;
    }
    await createUser(deps, {
      name: process.env.SEED_ADMIN_NAME ?? 'Admin',
      email,
      password,
      roles: ['admin'],
    });
    deps.logger.info({ email }, 'first admin created');
  } finally {
    await Promise.allSettled([deps.db.$disconnect(), deps.blacklist.close()]);
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exitCode = 1;
});
