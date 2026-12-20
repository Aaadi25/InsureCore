import { createHash } from 'node:crypto';
import { logger } from '../lib/logger';

/** Payment provider port. The real integration would be a PSP sandbox (Stripe/Razorpay test mode). */
export interface PaymentGateway {
  readonly kind: 'mock-sandbox';
  /** Must be idempotent on idempotencyKey: calling twice with the same key returns the same result and charges once. */
  pay(p: { idempotencyKey: string; amount: string; kind: 'premium' | 'settlement'; reference: string }): Promise<{ providerRef: string; status: 'succeeded' | 'failed' }>;
}
export class PaymentTransientError extends Error {}

/**
 * MOCK payment sandbox (clearly labelled; no money moves). Deterministic: amount 13.13 is declined, 99.99 times out once per key
 * (to exercise retries). Keeps its own idempotency ledger like a real PSP.
 */
export class MockPaymentGateway implements PaymentGateway {
  readonly kind = 'mock-sandbox' as const;
  private ledger = new Map<string, { providerRef: string; status: 'succeeded' | 'failed' }>();
  private flaked = new Set<string>();
  calls = 0;
  async pay(p: { idempotencyKey: string; amount: string; kind: string; reference: string }) {
    this.calls++;
    const prev = this.ledger.get(p.idempotencyKey); if (prev) return prev;
    if (p.amount === '99.99' && !this.flaked.has(p.idempotencyKey)) { this.flaked.add(p.idempotencyKey); throw new PaymentTransientError('sandbox timeout'); }
    const r = { providerRef: `mockpay_${createHash('sha256').update(p.idempotencyKey).digest('hex').slice(0, 20)}`, status: (p.amount === '13.13' ? 'failed' : 'succeeded') as 'succeeded' | 'failed' };
    this.ledger.set(p.idempotencyKey, r);
    logger.info({ mock: true, kind: p.kind, providerRef: r.providerRef, status: r.status }, 'MOCK payment sandbox call');
    return r;
  }
}
let current: PaymentGateway = new MockPaymentGateway();
export const getPayments = () => current;
export const setPayments = (g: PaymentGateway) => { current = g; };

/** Retries only transient errors, with the SAME idempotency key, so a retry can never double-charge. */
export async function payWithRetry(p: Parameters<PaymentGateway['pay']>[0], attempts = 3) {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try { return await getPayments().pay(p); }
    catch (e) { last = e; if (!(e instanceof PaymentTransientError)) throw e; logger.warn({ attempt: i, ref: p.reference }, 'payment transient error, retrying'); await new Promise((r) => setTimeout(r, 50 * i)); }
  }
  throw last;
}
