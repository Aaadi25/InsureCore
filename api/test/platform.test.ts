// Assessment 08 (signed payment webhooks, retries), observability, platform admin, realtime events, invitations.
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { sign } from '../src/modules/webhooks/webhooks.routes';
import { api, app, auth, mkClaim, P, readStream, resetDb, signup, sleep, stopEngineStub, toApproved, world, type World } from './helpers';

let w: World; let base = ''; let server: import('node:http').Server;
beforeAll(async () => { await resetDb(); w = await world('Platform Org'); await pool.query(`UPDATE policies SET effective_from = current_date - 30 WHERE id=$1`, [w.policy.id]); server = app.listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`; });
afterAll(async () => { server.closeAllConnections(); server.close(); await stopEngineStub(); await pool.end(); });

describe('signed payment webhook', () => {
  const secret = 'webhook-secret-0123456789';
  const post = (raw: string, ts = String(Math.floor(Date.now() / 1000)), sig = sign(secret, ts, raw)) => api().post('/api/v1/webhooks/payments').set('content-type', 'application/json').set('x-ws-timestamp', ts).set('x-ws-signature', sig).send(raw);
  let d = 0; const ymd = () => new Date(Date.now() - (d++) * 86_400_000).toISOString().slice(0, 10);
  async function pendingPayment() {
    const c = await toApproved(w, undefined, { incidentDate: ymd() });
    return (await pool.query(`INSERT INTO payments(org_id,kind,policy_id,claim_id,amount,idempotency_key,created_by) VALUES ($1,'settlement',$2,$3,10,$4,$5) RETURNING id`, [w.orgId, w.policy.id, c.id, `wh-${c.id}`, w.finance.userId])).rows[0].id as string;
  }
  it('accepts a valid signature once, resolves the pending payment, ignores the duplicate delivery', async () => {
    const id = await pendingPayment(); const raw = JSON.stringify({ id: `evt_${id}`, orgId: w.orgId, paymentId: id, type: 'payment.succeeded', providerRef: 'mockpay_x' });
    const a = await post(raw); const b = await post(raw);
    expect(a.status).toBe(202); expect(b.status).toBe(200); expect(b.body.data.duplicate).toBe(true);
    expect((await pool.query('SELECT status FROM payments WHERE id=$1', [id])).rows[0].status).toBe('succeeded');
    const late = JSON.stringify({ id: `evt2_${id}`, orgId: w.orgId, paymentId: id, type: 'payment.failed' });
    expect((await post(late)).status).toBe(202); // out-of-order event never overwrites a final state
    expect((await pool.query('SELECT status FROM payments WHERE id=$1', [id])).rows[0].status).toBe('succeeded');
  });
  it('rejects bad, tampered, stale and missing signatures (401), unknown payments (404) and malformed payloads (400)', async () => {
    const id = await pendingPayment(); const raw = JSON.stringify({ id: `evt3_${id}`, orgId: w.orgId, paymentId: id, type: 'payment.failed' });
    const ts = String(Math.floor(Date.now() / 1000));
    expect((await post(raw, ts, 'a'.repeat(64))).status).toBe(401);
    expect((await post(raw, ts, sign(secret, ts, raw + ' '))).status).toBe(401);
    const old = String(Math.floor(Date.now() / 1000) - 3600); expect((await post(raw, old, sign(secret, old, raw))).status).toBe(401);
    expect((await api().post('/api/v1/webhooks/payments').set('content-type', 'application/json').send(raw)).status).toBe(401);
    expect((await post(JSON.stringify({ id: 'e', orgId: w.orgId, paymentId: '00000000-0000-4000-8000-000000000000', type: 'payment.failed' }))).status).toBe(404);
    expect((await post(JSON.stringify({ id: '', type: 'Bad' }))).status).toBe(400);
    const other = await signup('Hook B');
    expect((await post(JSON.stringify({ id: 'x1', orgId: other.orgId, paymentId: id, type: 'payment.failed' }))).status).toBe(404); // cross-tenant
  });
});

describe('platform admin', () => {
  async function admin() {
    const u = (await pool.query(`INSERT INTO users(email,name,password_hash,is_platform_admin) VALUES ($1,'Admin','x',true) RETURNING id`, [`admin${Date.now()}${Math.random()}@example.com`])).rows[0];
    return { id: u.id as string, token: jwt.sign({ sid: 's', adm: true }, process.env.JWT_ACCESS_SECRET!, { subject: u.id, expiresIn: 600 }) };
  }
  it('is forbidden for tenant admins; sees only counts and org metadata', async () => {
    expect((await api().get('/api/v1/admin/overview').set(auth(w.admin.token))).status).toBe(403);
    const a = await admin(); const ov = await api().get('/api/v1/admin/overview').set(auth(a.token));
    expect(ov.status).toBe(200); expect(ov.body.data.policies).toBeGreaterThan(0);
    expect(JSON.stringify((await api().get('/api/v1/admin/organizations').set(auth(a.token))).body)).not.toContain('Pat Synthetic');
  });
  it('disabling a user kills refresh tokens and is audited; lists failed jobs', async () => {
    const a = await admin(); const victim = await signup('Victim Org');
    expect((await api().patch(`/api/v1/admin/users/${victim.userId}/active`).set(auth(a.token)).send({ isActive: false })).status).toBe(204);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: victim.refresh })).status).toBe(401);
    expect((await pool.query(`SELECT 1 FROM audit_logs WHERE action='admin.user.disable' AND resource_id=$1`, [victim.userId])).rowCount).toBe(1);
    expect((await api().get('/api/v1/admin/failed-jobs').set(auth(a.token))).status).toBe(200);
  });
});

describe('observability and realtime', () => {
  it('exposes Prometheus metrics with bounded labels, health and readiness', async () => {
    const c = (await mkClaim(w, { cause: 'metrics_test', incidentDate: new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10) })).body.data;
    await api().post(P(w.orgId, `/claims/${c.id}/assign`)).set(auth(w.officer.token)).send({ version: 99 });
    const m = await api().get('/metrics');
    expect(m.text).toContain('http_requests_total'); expect(m.text).toMatch(/version_conflicts_total [1-9]/);
    expect(m.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect((await api().get('/health')).body.status).toBe('ok'); expect((await api().get('/ready')).body.status).toBe('ready');
  });
  it('staff receive claim events for their org; policyholders and other orgs do not', async () => {
    const other = await world('RT Other');
    const staff = readStream(`${base}/orgs/${w.orgId}/events`, auth(w.officer.token), 4000, (x) => x.includes('event: claim.submit'));
    const holderStream = readStream(`${base}/orgs/${w.orgId}/events`, auth(w.holder.token), 1500);
    const otherStream = readStream(`${base}/orgs/${other.orgId}/events`, auth(other.admin.token), 1500);
    await sleep(400);
    const c = (await mkClaim(w, { cause: 'realtime_test', incidentDate: new Date(Date.now() - 21 * 86_400_000).toISOString().slice(0, 10) })).body.data;
    expect(await staff).toContain(c.id);
    expect(await holderStream).not.toContain('claim.submit'); expect(await otherStream).not.toContain('claim.submit');
    expect((await fetch(`${base}/orgs/${w.orgId}/events`, { headers: auth(other.admin.token) })).status).toBe(404);
  });
});

describe('invitations', () => {
  it('admin invites a claims officer; accepting grants exactly that role; admin role cannot be invited', async () => {
    const inv = await api().post(P(w.orgId, '/invitations')).set(auth(w.admin.token)).send({ email: 'newofficer@example.test', role: 'claims_officer' });
    expect(inv.status).toBe(201);
    expect((await api().post(P(w.orgId, '/invitations')).set(auth(w.admin.token)).send({ email: 'x@example.test', role: 'admin' })).status).toBe(400);
    expect((await api().post(P(w.orgId, '/invitations')).set(auth(w.agent.token)).send({ email: 'y@example.test', role: 'agent' })).status).toBe(403);
    const s = await api().post('/api/v1/auth/signup').send({ email: 'newofficer@example.test', password: 'correct-horse-battery', name: 'New Officer', orgName: 'Own space' });
    const acc = await api().post('/api/v1/invitations/accept').set(auth(s.body.data.accessToken)).send({ token: inv.body.data.token });
    expect(acc.body.data.role).toBe('claims_officer');
  });
});
