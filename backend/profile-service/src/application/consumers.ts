import type { DomainEvent, EventHandlers, EventType } from '@mirona/shared';
import { Prisma } from '../db';
import type { ProfileDeps } from './deps';
import { publishProfile } from './profiles';

// Runs the handler once per event id, even when the publisher retries the delivery.
async function once<T extends EventType>(
  deps: ProfileDeps,
  event: DomainEvent<T>,
  apply: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<boolean> {
  try {
    await deps.db.$transaction(async (tx) => {
      await tx.processedEvent.create({ data: { id: event.id, type: event.type } });
      await apply(tx);
    });
    return true;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false;
    throw error;
  }
}

async function setOwnerProfilesStatus(
  deps: ProfileDeps,
  userId: string,
  from: 'active' | 'suspended',
  to: 'active' | 'suspended' | 'deleted',
) {
  await deps.db.$transaction(async (tx) => {
    const profiles = await tx.profile.findMany({
      where: { ownerUserId: userId, status: from },
      select: { id: true },
    });
    await tx.profile.updateMany({
      where: { id: { in: profiles.map((p) => p.id) } },
      data: { status: to },
    });
    for (const profile of profiles) await publishProfile(deps, profile.id, tx);
  });
}

export function createEventHandlers(deps: ProfileDeps): EventHandlers {
  return {
    UserCreated: async (event) => {
      if (!event.data.roles.includes('client')) return;
      await deps.db.clientProfile.upsert({
        where: { userId: event.data.userId },
        create: { userId: event.data.userId, name: event.data.name, phone: event.data.phone },
        update: {},
      });
    },

    // a suspended account's profiles disappear from search until it's reactivated
    UserSuspended: async (event) => setOwnerProfilesStatus(deps, event.data.userId, 'active', 'suspended'),
    UserReactivated: async (event) => setOwnerProfilesStatus(deps, event.data.userId, 'suspended', 'active'),

    // GDPR: the user's profiles go, their reviews stay but anonymized
    UserDeleted: async (event) => {
      const { userId } = event.data;
      await setOwnerProfilesStatus(deps, userId, 'active', 'deleted');
      await setOwnerProfilesStatus(deps, userId, 'suspended', 'deleted');
      await deps.db.$transaction([
        deps.db.clientProfile.deleteMany({ where: { userId } }),
        deps.db.review.updateMany({
          where: { authorUserId: userId },
          data: { authorUserId: null, authorName: 'Client' },
        }),
        deps.db.completedBooking.deleteMany({ where: { userId } }),
      ]);
    },

    // spec 4.6: booking counts on the profile
    BookingCreated: async (event) => {
      await once(deps, event, async (tx) => {
        const ids = [event.data.barberId, event.data.salonId].filter((id): id is string => Boolean(id));
        await tx.profile.updateMany({ where: { id: { in: ids } }, data: { bookingCount: { increment: 1 } } });
      });
    },
    BookingCancelled: async (event) => {
      await once(deps, event, async (tx) => {
        const ids = [event.data.barberId, event.data.salonId].filter((id): id is string => Boolean(id));
        await tx.profile.updateMany({
          where: { id: { in: ids }, bookingCount: { gt: 0 } },
          data: { bookingCount: { decrement: 1 } },
        });
      });
    },

    // the client may now review this booking
    BookingCompleted: async (event) => {
      const { bookingId, userId, barberId, salonId } = event.data;
      await deps.db.completedBooking.upsert({
        where: { bookingId },
        create: { bookingId, userId, barberId, salonId },
        update: {},
      });
    },
  };
}
