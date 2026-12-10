import { notFound } from '@mirona/shared';
import type { PayoutStatus } from '../db';
import { toMajor, type PaymentDeps } from './payments';

// spec 8.3: payouts per salon (or independent barber) for a period, minus the platform commission
export async function runPayouts(deps: PaymentDeps, periodStart: Date, periodEnd: Date) {
  const intents = await deps.db.paymentIntent.findMany({
    where: {
      status: { in: ['succeeded', 'partially_refunded', 'refunded'] },
      createdAt: { gte: periodStart, lt: periodEnd },
    },
    select: { payeeId: true, currency: true, amount: true, amountRefunded: true },
  });

  const totals = new Map<string, { payeeId: string; currency: string; gross: number; count: number }>();
  for (const intent of intents) {
    const key = `${intent.payeeId}:${intent.currency}`;
    const entry = totals.get(key) ?? {
      payeeId: intent.payeeId,
      currency: intent.currency,
      gross: 0,
      count: 0,
    };
    entry.gross += intent.amount - intent.amountRefunded;
    entry.count += 1;
    totals.set(key, entry);
  }

  const scheduledDate = new Date(periodEnd.getTime() + deps.env.PAYOUT_DELAY_DAYS * 86_400_000);
  const payouts = [];
  for (const entry of totals.values()) {
    if (entry.gross <= 0) continue;
    const fee = Math.round((entry.gross * deps.env.PLATFORM_FEE_PERCENT) / 100);
    const data = {
      grossAmount: entry.gross,
      feeAmount: fee,
      netAmount: entry.gross - fee,
      paymentCount: entry.count,
      scheduledDate,
    };
    const key = {
      payeeId_periodStart_periodEnd_currency: {
        payeeId: entry.payeeId,
        periodStart,
        periodEnd,
        currency: entry.currency,
      },
    };
    // a payout already paid is a fact: running the period again doesn't rewrite it
    const existing = await deps.db.payout.findUnique({ where: key });
    if (existing?.status === 'paid') {
      payouts.push(existing);
      continue;
    }
    // running the same period again updates the scheduled payout instead of paying twice
    payouts.push(
      await deps.db.payout.upsert({
        where: key,
        create: { payeeId: entry.payeeId, periodStart, periodEnd, currency: entry.currency, ...data },
        update: { ...data },
      }),
    );
  }
  return payouts.map(toPayoutView);
}

export async function listPayouts(deps: PaymentDeps, payeeId?: string) {
  const payouts = await deps.db.payout.findMany({
    where: payeeId ? { payeeId } : {},
    orderBy: { periodStart: 'desc' },
  });
  return payouts.map(toPayoutView);
}

export async function setPayoutStatus(
  deps: PaymentDeps,
  id: string,
  status: Exclude<PayoutStatus, 'scheduled'>,
) {
  const payout = await deps.db.payout.findUnique({ where: { id } });
  if (!payout) throw notFound('Payout');
  return toPayoutView(await deps.db.payout.update({ where: { id }, data: { status } }));
}

// spec 8.3: reconciliation, what the ledger says happened in a period, per currency
export async function reconciliation(deps: PaymentDeps, from: Date, to: Date) {
  const rows = await deps.db.transaction.groupBy({
    by: ['currency', 'kind', 'status'],
    where: { eventTs: { gte: from, lt: to } },
    _sum: { amount: true },
    _count: true,
  });
  const unprocessedWebhooks = await deps.db.webhookEvent.count({
    where: { processedAt: null, receivedAt: { gte: from, lt: to } },
  });
  return {
    from,
    to,
    lines: rows.map((row) => ({
      currency: row.currency,
      kind: row.kind,
      status: row.status,
      count: row._count,
      amount: toMajor(row._sum.amount ?? 0),
    })),
    unprocessedWebhooks,
  };
}

function toPayoutView(payout: Awaited<ReturnType<PaymentDeps['db']['payout']['findUniqueOrThrow']>>) {
  return {
    id: payout.id,
    payeeId: payout.payeeId,
    periodStart: payout.periodStart,
    periodEnd: payout.periodEnd,
    currency: payout.currency,
    grossAmount: toMajor(payout.grossAmount),
    feeAmount: toMajor(payout.feeAmount),
    netAmount: toMajor(payout.netAmount),
    paymentCount: payout.paymentCount,
    status: payout.status,
    scheduledDate: payout.scheduledDate,
  };
}
