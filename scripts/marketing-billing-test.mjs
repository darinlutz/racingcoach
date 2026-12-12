import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { cancellationEvent, refundEvent } from '../src/lib/marketing/billingRules.ts';

const events = [];
export async function recordMarketingEvent(event) {
  events.push(event);
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/marketing/events') return { url: import.meta.url, shortCircuit: true };
    if (specifier === './billingRules') return next('./billingRules.ts', context);
    return next(specifier, context);
  },
});

const billing = import('../src/lib/marketing/billing.ts');
const account = { userId: 25, subscriptionId: 'sub_1', tier: 'Gold' };
const invoice = {
  id: 'in_1', status: 'paid', amount_paid: 399, total: 999, currency: 'usd', livemode: true,
  billing_reason: 'subscription_cycle', status_transitions: { paid_at: 20 }, created: 19,
  payments: { data: [{ status: 'paid', payment: { payment_intent: 'pi_1' } }] },
};
const previous = { ...invoice, id: 'in_0', status_transitions: { paid_at: 10 }, created: 9, payments: { data: [] } };
const refund = { id: 're_1', status: 'succeeded', amount: 100, currency: 'usd', created: 30 };
const subscription = { id: 'sub_1', status: 'canceled', ended_at: 40, livemode: true };

test('first actual payment after a free period uses the discounted amount', async () => {
  const { recordPayment } = await billing;
  const free = { ...previous, amount_paid: 0 };
  const stripe = { invoices: { list: () => [invoice, free] } };
  for (const ignored of [free, { ...invoice, status: 'open' }, { ...invoice, livemode: false }]) {
    await recordPayment(stripe, account, ignored);
  }
  assert.equal(events.length, 0);
  await recordPayment(stripe, account, invoice, async () => []);
  const event = events.pop();
  assert.equal(event.name, 'purchase');
  assert.equal(event.amountMinor, 399);
  assert.equal(event.currency, 'USD');
  assert.equal(event.transactionId, invoice.id);
  assert.equal(event.occurredAt.getTime(), 20000);
});

test('a prior positive invoice marks a renewal even without a local ledger', async () => {
  const { recordPayment } = await billing;
  await recordPayment({ invoices: { list: () => [invoice, previous] } }, account, invoice);
  assert.equal(events.pop().name, 'subscription_renewed');
  const stripe = { invoices: { list: ({ subscription }) => subscription === 'sub_old' ? [previous] : [] } };
  await recordPayment(stripe, account, { ...invoice, billing_reason: 'subscription_create' }, async () => ['sub_old']);
  assert.equal(events.pop().name, 'subscription_renewed');
});

test('historical ledger is chronological, replay-safe and never sent live', async () => {
  const { collectBillingHistory, saveBillingHistory } = await billing;
  const history = [];
  const stripe = { refunds: { list: () => [refund, { ...refund, status: 'failed' }] } };
  await collectBillingHistory(stripe, history, account, subscription, [invoice, previous]);
  await saveBillingHistory(history);
  assert.deepEqual(events.map(event => event.name), ['purchase', 'subscription_renewed', 'refund', 'subscription_cancelled']);
  assert.ok(events.every(event => event.historical));
  assert.equal(events[1].key, 'stripe:invoice:in_1');
  assert.equal(events[2].transactionId, invoice.id);
  assert.equal(events[2].amountMinor, 100);
  assert.equal(events[2].key, refundEvent(account, invoice.id, refund).key);
  assert.notEqual(events[2].key, refundEvent(account, invoice.id, { ...refund, id: 're_2' }).key);
  assert.equal(cancellationEvent(account, { ...subscription, status: 'active', cancel_at_period_end: true }), null);
});
