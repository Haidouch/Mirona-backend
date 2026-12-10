import type { EventHandlers } from '@mirona/shared';
import { indexDocument, removeDocument, type SearchDeps } from './indexer';

// The index follows profile-service through its events (spec 7.6), received from RabbitMQ.
export function createEventHandlers(deps: SearchDeps): EventHandlers {
  return {
    ProfileUpdated: async (event) => {
      const applied = await indexDocument(deps, event.data, new Date(event.occurredAt));
      if (!applied) deps.logger.debug({ profileId: event.data.profileId }, 'older profile state ignored');
    },
    ProfileDeleted: async (event) => removeDocument(deps, event.data.profileId),
  };
}
