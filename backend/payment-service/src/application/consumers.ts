import { AppError, type EventHandlers } from '@mirona/shared';
import { refund, type PaymentDeps } from './payments';

// Commands from the booking saga, received from RabbitMQ.
export function createEventHandlers(deps: PaymentDeps): EventHandlers {
  return {
    // a cancelled booking (or one paid after it was cancelled) gets its money back
    RefundRequested: async ({ data }) => {
      try {
        // idempotent: a redelivered command finds its refund in the ledger
        await refund(deps, data.paymentId, {
          amount: data.amount,
          idempotencyKey: data.idempotencyKey,
          reason: data.reason,
        });
      } catch (error) {
        // a gateway or database outage is retried by the broker; a refund that can never succeed is reported
        // back so the booking records it and support can follow up
        if (!(error instanceof AppError) || error.status >= 500) throw error;
        deps.logger.error(
          { err: error, paymentId: data.paymentId, bookingId: data.bookingId },
          'refund refused',
        );
        await deps.db.$transaction((tx) =>
          deps.events.publish(
            'RefundFailed',
            {
              paymentId: data.paymentId,
              bookingId: data.bookingId,
              amount: data.amount,
              idempotencyKey: data.idempotencyKey,
              reason: `${error.code}: ${error.message}`,
            },
            tx,
          ),
        );
      }
    },
  };
}
