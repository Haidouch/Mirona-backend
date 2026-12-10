import { randomUUID } from 'node:crypto';
import express, { Router, type Express } from 'express';
import { z } from 'zod';
import {
  currentUser,
  input,
  ok,
  requireInternalToken,
  requireRoles,
  validate,
  type AuthMiddleware,
} from '@mirona/shared';
import * as payments from '../application/payments';
import * as reports from '../application/reports';

const id = z.string().uuid();
const idParam = z.object({ id });
const money = z.number().positive().max(1_000_000).multipleOf(0.01);

const intentBody = z
  .object({
    bookingId: id,
    userId: id,
    payeeId: id,
    amount: money,
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/),
    method: z.enum(['card']).default('card'),
    idempotencyKey: z.string().min(8).max(200),
  })
  .strict();
const adminRefundBody = z.object({ amount: money.optional() }).strict();
const bookingQuery = z.object({ bookingId: id });
const periodQuery = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine((q) => q.from < q.to, 'from must be before to');
const runPayoutsBody = z
  .object({ periodStart: z.coerce.date(), periodEnd: z.coerce.date() })
  .refine((b) => b.periodStart < b.periodEnd, 'periodStart must be before periodEnd');
const payoutsQuery = z.object({ payeeId: id.optional() });
const payoutStatusBody = z.object({ status: z.enum(['paid', 'failed']) });

// Stripe signs the exact bytes it sent, so the webhook gets the raw body (mounted before the JSON parser).
export function mountWebhook(app: Express, deps: payments.PaymentDeps): void {
  app.post('/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const result = await payments.handleWebhook(deps, req.body as Buffer, req.header('stripe-signature'));
    res.json({ received: true, duplicate: result.duplicate });
  });
}

export function createRoutes(deps: payments.PaymentDeps, auth: AuthMiddleware): Router {
  const router = Router();
  const internal = requireInternalToken(deps.env.INTERNAL_TOKEN);
  const adminOnly = [auth.authenticate, requireRoles('admin')] as const;

  // --- reports (admin) and payouts ---
  router.get(
    '/payments/reports/reconciliation',
    ...adminOnly,
    validate({ query: periodQuery }),
    async (_req, res) => {
      const { from, to } = input<never, typeof periodQuery>(res).query;
      ok(res, await reports.reconciliation(deps, from, to));
    },
  );
  router.post(
    '/payments/payouts/run',
    ...adminOnly,
    validate({ body: runPayoutsBody }),
    async (_req, res) => {
      const { periodStart, periodEnd } = input<typeof runPayoutsBody>(res).body;
      ok(res, await reports.runPayouts(deps, periodStart, periodEnd));
    },
  );
  // a salon (or barber) sees its own payouts; admins see everyone's
  router.get('/payments/payouts', auth.authenticate, validate({ query: payoutsQuery }), async (req, res) => {
    const { payeeId } = input<never, typeof payoutsQuery>(res).query;
    const user = currentUser(req);
    if (payeeId) await payments.assertOwnsPayee(deps, user, payeeId);
    else if (!user.roles.includes('admin')) {
      ok(res, []);
      return;
    }
    ok(res, await reports.listPayouts(deps, payeeId));
  });
  router.patch(
    '/payments/payouts/:id',
    ...adminOnly,
    validate({ params: idParam, body: payoutStatusBody }),
    async (_req, res) => {
      const { params, body } = input<typeof payoutStatusBody, never, typeof idParam>(res);
      ok(res, await reports.setPayoutStatus(deps, params.id, body.status));
    },
  );

  // --- one payment ---
  router.get('/payments/:id', auth.authenticate, validate({ params: idParam }), async (req, res) => {
    ok(
      res,
      await payments.getPayment(deps, currentUser(req), input<never, never, typeof idParam>(res).params.id),
    );
  });
  router.post(
    '/payments/:id/refund',
    ...adminOnly,
    validate({ params: idParam, body: adminRefundBody }),
    async (req, res) => {
      const { params, body } = input<typeof adminRefundBody, never, typeof idParam>(res);
      // send an Idempotency-Key header so a retried request refunds once, not twice
      const key = req.header('idempotency-key') ?? randomUUID();
      ok(
        res,
        await payments.refund(deps, params.id, {
          amount: body.amount,
          idempotencyKey: `admin-${params.id}-${key}`,
          reason: 'admin',
        }),
      );
    },
  );

  // --- booking-service ---
  router.post('/internal/payments/intents', internal, validate({ body: intentBody }), async (_req, res) => {
    ok(res, await payments.createIntent(deps, input<typeof intentBody>(res).body), 201);
  });
  router.post('/internal/payments/:id/sync', internal, validate({ params: idParam }), async (_req, res) => {
    ok(res, await payments.syncStatus(deps, input<never, never, typeof idParam>(res).params.id));
  });
  router.get('/internal/payments', internal, validate({ query: bookingQuery }), async (_req, res) => {
    ok(res, await payments.listForBooking(deps, input<never, typeof bookingQuery>(res).query.bookingId));
  });

  return router;
}
