import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { tx } from '../../db/pool';
import { audit } from '../../lib/audit';
import { AppError, notFound } from '../../lib/errors';
import { asyncH } from '../../middleware/core';

const TOLERANCE_SECONDS = 300; // reject old/replayed deliveries
// Payment provider callback contract (mock sandbox). The provider retries until it gets a 2xx; duplicates are acknowledged and ignored.
const payload = z.object({ id: z.string().min(1).max(100), orgId: z.string().uuid(), paymentId: z.string().uuid(), type: z.enum(['payment.succeeded', 'payment.failed']), providerRef: z.string().max(100).optional() });

export function sign(secret: string, timestamp: string, raw: Buffer | string) { return createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex'); }
function verify(secret: string, ts: string | undefined, sig: string | undefined, raw: Buffer) {
  if (!ts || !sig || !/^\d{10}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > TOLERANCE_SECONDS) return false;
  return timingSafeEqual(Buffer.from(sign(secret, ts, raw), 'hex'), Buffer.from(sig, 'hex'));
}

export const webhookRoutes = Router();
// X-WS-Timestamp + X-WS-Signature = HMAC-SHA256(secret, "<timestamp>.<raw body>").
webhookRoutes.post('/payments', asyncH(async (req, res) => {
  if (!config.WEBHOOK_SIGNING_SECRET) throw new AppError(503, 'WEBHOOKS_NOT_CONFIGURED', 'Webhooks are not configured');
  const raw: Buffer | undefined = (req as any).rawBody;
  if (!raw || !verify(config.WEBHOOK_SIGNING_SECRET, req.header('x-ws-timestamp'), req.header('x-ws-signature'), raw)) throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
  const p = payload.safeParse(req.body);
  if (!p.success) throw new AppError(400, 'VALIDATION_ERROR', 'Invalid webhook payload');
  const e = p.data;
  const duplicate = await tx(async (c) => {
    const pay = (await c.query('SELECT * FROM payments WHERE org_id=$1 AND id=$2 FOR UPDATE', [e.orgId, e.paymentId])).rows[0];
    if (!pay) throw notFound('Payment');
    const ins = await c.query(`INSERT INTO webhook_events(provider,event_id) VALUES ('payments',$1) ON CONFLICT DO NOTHING`, [e.id]);
    if (!ins.rowCount) return true; // already processed
    // only a pending payment can be resolved by the callback; a final state is never overwritten (out-of-order safe)
    if (pay.status === 'pending') await c.query(`UPDATE payments SET status=$2, provider_ref=COALESCE(provider_ref,$3), updated_at=now() WHERE id=$1`, [pay.id, e.type === 'payment.succeeded' ? 'succeeded' : 'failed', e.providerRef ?? null]);
    await audit(c, { orgId: e.orgId, actorId: null, action: `webhook.${e.type}`, resourceType: 'payment', resourceId: pay.id, requestId: req.id, metadata: { eventId: e.id, previous: pay.status } });
    return false;
  });
  res.status(duplicate ? 200 : 202).json({ data: { received: true, duplicate } });
}));
