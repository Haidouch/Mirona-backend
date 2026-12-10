import type { Prisma, Role, UserStatus } from '../db';
import bcrypt from 'bcrypt';
import { badRequest, conflict, forbidden, notFound, skipOf, type PageQuery } from '@mirona/shared';
import {
  assertPasswordPolicy,
  normalizeEmail,
  normalizePhone,
  toPublicUser,
  type PublicUser,
} from '../domain/identity';
import type { AuthDeps } from './deps';
import { forgetCachedStatus, revokeAllSessions } from './sessions';

export interface UserFilter {
  status?: UserStatus;
  role?: Role;
  q?: string;
}

export async function listUsers(deps: AuthDeps, filter: UserFilter, page: PageQuery) {
  const where: Prisma.UserWhereInput = {
    ...(filter.status && { status: filter.status }),
    ...(filter.role && { roles: { has: filter.role } }),
    ...(filter.q && {
      OR: [
        { name: { contains: filter.q, mode: 'insensitive' } },
        { email: { contains: filter.q, mode: 'insensitive' } },
        { phone: { contains: filter.q } },
      ],
    }),
  };
  const [users, total] = await deps.db.$transaction([
    deps.db.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: skipOf(page), take: page.size }),
    deps.db.user.count({ where }),
  ]);
  return { users: users.map(toPublicUser), total };
}

export async function getUser(deps: AuthDeps, id: string): Promise<PublicUser> {
  const user = await deps.db.user.findUnique({ where: { id } });
  if (!user) throw notFound('User');
  return toPublicUser(user);
}

export async function setUserStatus(
  deps: AuthDeps,
  actorId: string,
  id: string,
  status: 'active' | 'suspended',
  reason: string | null,
): Promise<PublicUser> {
  if (actorId === id) throw forbidden('You cannot change the status of your own account');
  const user = await deps.db.user.findUnique({ where: { id } });
  if (!user || user.status === 'deleted') throw notFound('User');
  if (user.status === status) return toPublicUser(user);

  const updated = await deps.db.$transaction(async (tx) => {
    const changed = await tx.user.update({
      where: { id },
      data: { status, suspendedReason: status === 'suspended' ? reason : null },
    });
    if (status === 'suspended') await deps.events.publish('UserSuspended', { userId: id, reason }, tx);
    else await deps.events.publish('UserReactivated', { userId: id }, tx);
    return changed;
  });
  forgetCachedStatus(id);
  if (status === 'suspended') await revokeAllSessions(deps, id);
  return toPublicUser(updated);
}

// Admins create staff accounts (including other admins); sign-up can't create admins.
export async function createUser(
  deps: AuthDeps,
  input: { name: string; email: string; password: string; roles: Role[]; phone?: string },
): Promise<PublicUser> {
  assertPasswordPolicy(input.password, deps.env.PASSWORD_MIN_LENGTH);
  const email = normalizeEmail(input.email);
  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (await deps.db.user.findFirst({ where: { OR: [{ email }, ...(phone ? [{ phone }] : [])] } })) {
    throw conflict('An account with this e-mail or phone already exists', 'ACCOUNT_EXISTS');
  }
  if (input.roles.length === 0) throw badRequest('At least one role is required');
  const passwordHash = await bcrypt.hash(input.password, deps.env.BCRYPT_ROUNDS);
  const user = await deps.db.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        name: input.name,
        email,
        phone,
        roles: [...new Set(input.roles)],
        passwordHash,
        status: 'active',
        emailVerifiedAt: new Date(),
      },
    });
    await deps.events.publish(
      'UserCreated',
      { userId: created.id, roles: created.roles, name: created.name, email, phone },
      tx,
    );
    return created;
  });
  return toPublicUser(user);
}

export async function loginHistory(deps: AuthDeps, userId: string, page: PageQuery) {
  const where = { userId };
  const [entries, total] = await deps.db.$transaction([
    deps.db.loginAudit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: skipOf(page),
      take: page.size,
      select: {
        id: true,
        method: true,
        success: true,
        reason: true,
        ip: true,
        userAgent: true,
        createdAt: true,
      },
    }),
    deps.db.loginAudit.count({ where }),
  ]);
  return { entries, total };
}

// for other services: contact details for notifications, roles for authorization decisions
export async function internalUsers(deps: AuthDeps, ids: string[]) {
  const users = await deps.db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, email: true, phone: true, roles: true, status: true },
  });
  return users;
}

export const isFirstAdminMissing = async (deps: AuthDeps) =>
  (await deps.db.user.count({ where: { roles: { has: 'admin' }, status: { not: 'deleted' } } })) === 0;

export { revokeAllSessions };
