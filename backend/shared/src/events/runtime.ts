import type { Logger } from 'pino';
import { RabbitMqEventBus } from './broker';
import type { ServiceName } from './contracts';
import { OutboxRelay, type OutboxDatabase } from './outbox';
import type { EventHandlers, EventPublisher } from './publisher';
import { OutboxEventPublisher } from './publisher';

export interface EventingOptions {
  service: ServiceName;
  rabbitmqUrl: string;
  logger: Logger;
  // the service's database and publisher, when it publishes events (its outbox is relayed to RabbitMQ)
  outbox?: { db: OutboxDatabase; publisher: EventPublisher };
  // the events it consumes
  handlers?: EventHandlers;
}

export interface Eventing {
  bus: RabbitMqEventBus;
  relay: OutboxRelay | null;
  stop(): Promise<void>;
}

// Starts a service's messaging: the connection to RabbitMQ (in the background, with reconnection), the outbox
// relay, and the consumer of its queue. Called by each server.ts, never by tests.
export function startEventing({ service, rabbitmqUrl, logger, outbox, handlers }: EventingOptions): Eventing {
  let relay: OutboxRelay | null = null;
  const bus = new RabbitMqEventBus({
    url: rabbitmqUrl,
    logger,
    connectionName: `${service}-service`,
    // the relay starts once the broker is reachable; after a reconnection, what piled up goes out at once
    onConnected: () => (relay?.started ? relay.kick() : relay?.start()),
  });
  if (handlers) bus.subscribe(service, handlers);
  if (outbox) {
    const current = new OutboxRelay({ db: outbox.db, sink: bus, logger });
    relay = current;
    if (outbox.publisher instanceof OutboxEventPublisher) outbox.publisher.onRecorded = () => current.wake();
  }
  bus.start();
  return {
    bus,
    relay,
    async stop() {
      await relay?.stop();
      await bus.close();
    },
  };
}
