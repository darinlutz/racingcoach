import type Stripe from 'stripe';

export type BillingAccount = { userId: number; subscriptionId: string; tier?: string };

export function paidAt(invoice: Stripe.Invoice) {
  return invoice.livemode && invoice.status === 'paid' && invoice.amount_paid > 0
    ? invoice.status_transitions.paid_at ?? 0 : 0;
}

export function paymentEvent(account: BillingAccount, invoice: Stripe.Invoice, renewal: boolean) {
  const paid = paidAt(invoice);
  if (!paid) return null;
  return {
    ...account,
    name: renewal ? 'subscription_renewed' : 'purchase',
    key: `stripe:invoice:${invoice.id}`,
    transactionId: invoice.id,
    occurredAt: new Date(paid * 1000),
    amountMinor: invoice.amount_paid,
    currency: invoice.currency.toUpperCase(),
  };
}

export function refundEvent(account: BillingAccount, invoiceId: string, refund: Stripe.Refund) {
  if (refund.status !== 'succeeded' || refund.amount <= 0) return null;
  return {
    ...account,
    name: 'refund',
    key: `stripe:refund:${refund.id}`,
    transactionId: invoiceId,
    occurredAt: new Date(refund.created * 1000),
    amountMinor: refund.amount,
    currency: refund.currency.toUpperCase(),
  };
}

export function cancellationEvent(account: BillingAccount, subscription: Stripe.Subscription) {
  if (!subscription.livemode || subscription.status !== 'canceled' || !subscription.ended_at) return null;
  return {
    ...account,
    name: 'subscription_cancelled',
    key: `stripe:cancel:${subscription.id}`,
    occurredAt: new Date(subscription.ended_at * 1000),
  };
}
