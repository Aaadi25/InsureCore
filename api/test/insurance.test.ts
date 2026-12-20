// Assessment 02/03: quotes, underwriting referral, policy issue, renewal, endorsements (maker-checker), premium payment.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { api, auth, engine, P, resetDb, stopEngineStub, world, type World } from './helpers';

let w: World;
beforeAll(async () => { await resetDb(); w = await world(); });
afterAll(async () => { await stopEngineStub(); await pool.end(); });
beforeEach(() => { engine.mode = 'ok'; });
const quote = (token: string, extra: object = {}) => api().post(P(w.orgId, '/quotes')).set(auth(token)).send({ insuredId: w.insured.id, productId: w.product.id, sumInsured: '15000', termMonths: 12, risk: { vehicleAgeYears: 2, annualKm: 9000 }, ...extra });

describe('quotes', () => {
  it('fixture: product, verified insured, quote and active policy exist; premium comes from the engine with its rule version', async () => {
    expect(w.quote.premium).toBe('400.00'); expect(w.quote.rule_version).toBe('v1');
    expect(w.policy.status).toBe('active'); expect(w.policy.agent_id).toBe(w.agent.userId); expect(w.policy.holder_user_id).toBe(w.holder.userId);
    expect(engine.calls.at(-1)!.token).toBe('test-token-0123456789abcdef');
  });
  it('validates risk details per product line and rejects bad money values', async () => {
    expect((await quote(w.agent.token, { risk: { smoker: true } })).status).toBe(400);
    expect((await quote(w.agent.token, { sumInsured: '-5' })).status).toBe(400);
    expect((await quote(w.agent.token, { sumInsured: '10.123' })).status).toBe(400);
    expect((await quote(w.agent.token, { termMonths: 7 })).status).toBe(400);
  });
  it('large risks are referred; only an underwriter can accept, and the decision is audited', async () => {
    const q = (await quote(w.agent.token, { sumInsured: '2500000' })).body.data;
    expect(q.status).toBe('referred');
    expect((await api().post(P(w.orgId, '/policies')).set(auth(w.agent.token)).send({ quoteId: q.id })).body.error.code).toBe('QUOTE_NOT_ISSUABLE');
    expect((await api().post(P(w.orgId, `/quotes/${q.id}/underwrite`)).set(auth(w.agent.token)).send({ decision: 'accept', reason: 'ok' })).status).toBe(403);
    const u = await api().post(P(w.orgId, `/quotes/${q.id}/underwrite`)).set(auth(w.underwriter.token)).send({ decision: 'accept', reason: 'Garage-kept, clean history' });
    expect(u.body.data.status).toBe('quoted');
    expect((await pool.query(`SELECT actor_id FROM audit_logs WHERE action='quote.underwrite.accept' AND resource_id=$1`, [q.id])).rows[0].actor_id).toBe(w.underwriter.userId);
  });
  it('engine outage gives a safe 503 and stores nothing (failure path)', async () => {
    engine.mode = 'down'; const before = (await pool.query('SELECT count(*)::int n FROM quotes')).rows[0].n;
    const r = await quote(w.agent.token);
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('ANALYTICS_UNAVAILABLE'); expect(JSON.stringify(r.body)).not.toMatch(/stack|ECONN/);
    expect((await pool.query('SELECT count(*)::int n FROM quotes')).rows[0].n).toBe(before);
  });
  it('claims officers and finance cannot create quotes', async () => {
    expect((await quote(w.officer.token)).status).toBe(403); expect((await quote(w.finance.token)).status).toBe(403);
  });
});

describe('policy issue', () => {
  it('a quote can be issued exactly once, even with concurrent requests', async () => {
    const q = (await quote(w.agent.token)).body.data;
    const rs = await Promise.all(Array.from({ length: 5 }, () => api().post(P(w.orgId, '/policies')).set(auth(w.agent.token)).send({ quoteId: q.id })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409).every((r) => r.body.error.code === 'ALREADY_ISSUED')).toBe(true);
    const pol = rs.find((r) => r.status === 201)!.body.data;
    const d = (await api().get(P(w.orgId, `/policies/${pol.id}`)).set(auth(w.agent.token))).body.data;
    expect(d.coverages.find((c: any) => c.code === 'COLLISION').limit_amount).toBe('7500.00');  // 0.5 x 15,000 snapshot
    expect(d.premiums[0]).toMatchObject({ reason: 'issue', amount: '300.00', status: 'due' });
  });
  it('KYC must pass before issue (mock identity provider fails IDs ending 0000)', async () => {
    const i = (await api().post(P(w.orgId, '/insured')).set(auth(w.agent.token)).send({ fullName: 'Kim Fail', email: 'kim@example.test', dateOfBirth: '1990-01-01', nationalId: '123450000' })).body.data;
    expect(i.nationalId).toBe('XXX-XX-0000');
    expect((await api().post(P(w.orgId, `/insured/${i.id}/verify`)).set(auth(w.agent.token))).body.data.kycStatus).toBe('failed');
    const q = (await quote(w.agent.token, { insuredId: i.id })).body.data;
    const r = await api().post(P(w.orgId, '/policies')).set(auth(w.agent.token)).send({ quoteId: q.id });
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('KYC_REQUIRED');
  });
  it('rejects back-dated effective dates', async () => {
    const q = (await quote(w.agent.token)).body.data;
    expect((await api().post(P(w.orgId, '/policies')).set(auth(w.agent.token)).send({ quoteId: q.id, effectiveFrom: '2020-01-01' })).body.error.code).toBe('INVALID_EFFECTIVE_DATE');
  });
});

describe('endorsements, renewal and premiums', () => {
  it('endorsement: pro-rata premium delta, maker-checker approval, limits rescaled', async () => {
    const e = await api().post(P(w.orgId, `/policies/${w.policy.id}/endorsements`)).set(auth(w.agent.token)).send({ kind: 'sum_insured_change', effectiveDate: w.policy.effective_from, changes: { sumInsured: '30000' } });
    expect(e.status).toBe(201); expect(e.body.data.premium_delta).toBe('200.00'); // 400 * (30000/20000 - 1) * full term
    expect((await api().post(P(w.orgId, `/endorsements/${e.body.data.id}/decision`)).set(auth(w.agent.token)).send({ approve: true, reason: 'self' })).status).toBe(403);
    const d = await api().post(P(w.orgId, `/endorsements/${e.body.data.id}/decision`)).set(auth(w.underwriter.token)).send({ approve: true, reason: 'Vehicle upgrade' });
    expect(d.body.data.status).toBe('approved');
    const pol = (await api().get(P(w.orgId, `/policies/${w.policy.id}`)).set(auth(w.holder.token))).body.data;
    expect(pol.sum_insured).toBe('30000.00'); expect(pol.coverages.find((c: any) => c.code === 'COLLISION').limit_amount).toBe('15000.00');
    expect((await api().post(P(w.orgId, `/endorsements/${e.body.data.id}/decision`)).set(auth(w.underwriter.token)).send({ approve: false, reason: 'again' })).body.error.code).toBe('ALREADY_DECIDED');
  });
  it('renewal is only allowed in the renewal window and only once', async () => {
    expect((await api().post(P(w.orgId, `/policies/${w.policy.id}/renew`)).set(auth(w.agent.token))).body.error.code).toBe('OUTSIDE_RENEWAL_WINDOW');
    await pool.query(`UPDATE policies SET effective_from = current_date - 340, effective_to = current_date + 25 WHERE id=$1`, [w.policy.id]);
    const r = await api().post(P(w.orgId, `/policies/${w.policy.id}/renew`)).set(auth(w.agent.token));
    expect(r.status).toBe(201); expect(r.body.data.renewed_from).toBe(w.policy.id);
    expect((await api().post(P(w.orgId, `/policies/${w.policy.id}/renew`)).set(auth(w.agent.token))).body.error.code).toBe('ALREADY_RENEWED');
    await pool.query(`UPDATE policies SET effective_from = current_date, effective_to = current_date + 365 WHERE id=$1`, [w.policy.id]);
  });
  it('premium payment through the mock sandbox is idempotent and needs an Idempotency-Key', async () => {
    const prem = (await api().get(P(w.orgId, `/policies/${w.policy.id}`)).set(auth(w.holder.token))).body.data.premiums[0];
    const url = P(w.orgId, `/premiums/${prem.id}/pay`);
    expect((await api().post(url).set(auth(w.holder.token))).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const a = await api().post(url).set(auth(w.holder.token)).set('Idempotency-Key', 'prem-key-0001');
    const b = await api().post(url).set(auth(w.holder.token)).set('Idempotency-Key', 'prem-key-0001');
    expect(a.status).toBe(201); expect(b.status).toBe(201); expect(b.headers['idempotent-replayed']).toBe('true'); expect(b.body.data.id).toBe(a.body.data.id);
    expect((await api().post(url).set(auth(w.holder.token)).set('Idempotency-Key', 'prem-key-0002')).body.error.code).toBe('ALREADY_PAID');
    expect((await pool.query(`SELECT count(*)::int n FROM payments WHERE premium_id=$1 AND status='succeeded'`, [prem.id])).rows[0].n).toBe(1);
  });
});
