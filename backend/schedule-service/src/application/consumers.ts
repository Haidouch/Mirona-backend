import { AppError, type EventHandlers } from '@mirona/shared';
import { releaseLock, type ScheduleDeps } from './schedules';

// Commands from the booking saga, received from RabbitMQ.
export function createEventHandlers(deps: ScheduleDeps): EventHandlers {
  return {
    // a cancelled, rescheduled or failed booking gives its time back
    SlotReleaseRequested: async ({ data }) => {
      try {
        await releaseLock(deps, data.lockId, data.reason);
      } catch (error) {
        // nothing to release: done
        if (error instanceof AppError && error.status === 404) {
          deps.logger.warn({ lockId: data.lockId, bookingId: data.bookingId }, 'release of an unknown hold');
          return;
        }
        throw error;
      }
    },
  };
}
