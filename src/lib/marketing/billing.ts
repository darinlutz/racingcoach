import type Stripe from 'stripe';
import { recordMarketingEvent } from '@/lib/marketing/events';
import { cancellationEvent, paidAt, paymentEvent, refundEvent, type BillingAccount } from './billingRules';

export type BillingHistory = NonNullable<ReturnType<typeof paymentEvent | typeof refundEvent | typeof cancellationEvent>>[];

export async function recordPayment(
  stripe: Stripe,
  account: BillingAccount,
  invoice: Stripe.Invoice,
  otherSubscriptions: (account: BillingAccount) => Promise<string[]>
) {
  const paid = paidAt(invoice);
  if (!paid) return;
  async function hasPriorPayment(subscription: string) {
    for await (const previous of stripe.invoices.list({ subscription, status: 'paid', limit: 100 })) {
      const previousPaid = paidAt(previous);
      if (previousPaid && (previousPaid < paid || (previousPaid === paid && previous.created < invoice.created))) {
        return true;
      }
    }
    return false;
  }
  let renewal = invoice.billing_reason !== 'subscription_create' && await hasPriorPayment(account.subscriptionId);
  if (!renewal) {
    for (const subscription of await otherSubscriptions(account)) {
      if (await hasPriorPayment(subscription)) {
        renewal = true;
        break;
      }
    }
  }
  const payment = paymentEvent(account, invoice, renewal);
  if (payment) await recordMarketingEvent(payment);
}

export async function recordRefunds(
  stripe: Stripe,
  account: BillingAccount,
  invoiceId: string,
  filter: { payment_intent: string } | { charge: string },
  history?: BillingHistory
) {
  for await (const refund of stripe.refunds.list({ ...filter, limit: 100 })) {
    const event = refundEvent(account, invoiceId, refund);
    if (!event) continue;
    if (history) history.push(event);
    else await recordMarketingEvent(event);
  }
}

export async function collectBillingHistory(
  stripe: Stripe,
  history: BillingHistory,
  account: BillingAccount,
  subscription: Stripe.Subscription,
  invoices: Stripe.Invoice[]
) {
  const cancellation = cancellationEvent(account, subscription);
  if (cancellation) history.push(cancellation);
  const paid = invoices.filter(paidAt).sort((left, right) => paidAt(left) - paidAt(right) || left.created - right.created);
  for (const [index, invoice] of paid.entries()) {
    const event = paymentEvent(account, invoice, index > 0);
    if (event) history.push(event);
  }
  for (const invoice of paid) {
    const payments = invoice.payments && !invoice.payments.has_more
      ? invoice.payments.data : stripe.invoicePayments.list({ invoice: invoice.id, limit: 100 });
    for await (const { payment, status } of payments) {
      if (status !== 'paid') continue;
      const intent = payment.payment_intent;
      const charge = payment.charge;
      if (intent) {
        await recordRefunds(stripe, account, invoice.id, { payment_intent: typeof intent === 'string' ? intent : intent.id }, history);
      } else if (charge) {
        await recordRefunds(stripe, account, invoice.id, { charge: typeof charge === 'string' ? charge : charge.id }, history);
      }
    }
  }
}

export async function saveBillingHistory(history: BillingHistory) {
  history.sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  for (const event of history) await recordMarketingEvent({ ...event, historical: true });
}
