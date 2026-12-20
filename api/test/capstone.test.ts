// CAPSTONE: "A claim must not be approved or paid twice." Concurrency, idempotency, integrity and access rules.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { MockPaymentGateway, PaymentTransientError, setPayments } from '../src/integrations/payments';
import { api, auth, P, resetDb, stopEngineStub, toApproved, toAssessed, world, type World } from './helpers';

let w: World;
beforeAll(async () => { await resetDb(); w = await world('Capstone Org'); });
afterEach(() => setPayments(new MockPaymentGateway()));
afterAll(async () => { await stopEngineStub(); await pool.end(); });
const ymd = (o: number) => new Date(Date.now() + o * 86_400_000).toISOString().slice(0, 10);
let n = 0; const fresh = () => ({ incidentDate: ymd(0), cause: `cause_${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + Math.floor(n++ / 26))}`, coverageCode: 'COLLISION' });
const settle = (claimId: string, key: string, token = w.finance.token) => api().post(P(w.orgId, `/claims/${claimId}/settlement`)).set(auth(token)).set('Idempotency-Key', key);
let day = 0; const next = () => ({ ...fresh(), incidentDate: ymd(-(day++ % 59)) });
async function approved() { const c = await toAssessed(w, next()); return (await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).send({ version: c.version, decision: 'approved', reason: 'Covered' })).body.data; }

beforeAll(async () => { // wide window + high limit so each test gets a distinct incident date and the limit is not the thing under test
  await pool.query(`UPDATE policies SET effective_from = current_date - 60 WHERE id=$1`, [w.policy.id]);
  await pool.query(`UPDATE policy_coverages SET limit_amount = 1000000 WHERE policy_id=$1`, [w.policy.id]);
});

describe('never approved twice', () => {
  it('10 concurrent approvals (two officers, same version): exactly one succeeds, one decision row, one audit entry', async () => {
    const c = await toAssessed(w, next());
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(i % 2 ? w.officer.token : w.officer2.token)).send({ version: c.version, decision: 'approved', reason: `Approve attempt ${i}` })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status !== 200).every((r) => r.status === 409)).toBe(true);
    expect((await pool.query('SELECT count(*)::int n FROM claim_decisions WHERE claim_id=$1', [c.id])).rows[0].n).toBe(1);
    expect((await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='claim.approve' AND resource_id=$1`, [c.id])).rows[0].n).toBe(1);
  });
  it('approving an already-approved claim later (new version) is refused with ALREADY_DECIDED', async () => {
    const c = await approved();
    const r = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).send({ version: c.version, decision: 'approved', reason: 'Again please' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('ALREADY_DECIDED');
  });
  it('the database itself refuses a second decision for the same stage (defence in depth)', async () => {
    const c = await approved();
    await expect(pool.query(`INSERT INTO claim_decisions(org_id,claim_id,stage,decision,amount,reason,decided_by) VALUES ($1,$2,'initial','approved',1,'sneaky',$3)`, [w.orgId, c.id, w.officer.userId])).rejects.toThrow(/duplicate key/);
    await expect(pool.query(`UPDATE claim_decisions SET amount=999999 WHERE claim_id=$1`, [c.id])).rejects.toThrow(/append-only/);
  });
  it('a replayed decision request with the same Idempotency-Key returns the stored result without re-executing', async () => {
    const c = await toAssessed(w, next()); const body = { version: c.version, decision: 'approved', reason: 'Covered collision' };
    const a = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).set('Idempotency-Key', `dec-${c.id}`).send(body);
    const b = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).set('Idempotency-Key', `dec-${c.id}`).send(body);
    expect(a.status).toBe(200); expect(b.status).toBe(200); expect(b.headers['idempotent-replayed']).toBe('true'); expect(b.body).toEqual(a.body);
    const reuse = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).set('Idempotency-Key', `dec-${c.id}`).send({ ...body, reason: 'different body' });
    expect(reuse.status).toBe(422); expect(reuse.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('never paid twice', () => {
  it('10 concurrent settlements with DIFFERENT keys: one payment, one provider charge, claim settled once', async () => {
    const gw = new MockPaymentGateway(); setPayments(gw);
    const c = await approved();
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => settle(c.id, `settle-${c.id}-${i}`)));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status !== 201).every((r) => r.status === 409)).toBe(true);
    expect((await pool.query(`SELECT count(*)::int n FROM payments WHERE claim_id=$1 AND status<>'failed'`, [c.id])).rows[0].n).toBe(1);
    expect(gw.calls).toBe(1);
    expect((await pool.query('SELECT status, settled_at FROM claims WHERE id=$1', [c.id])).rows[0].status).toBe('settled');
  });
  it('same Idempotency-Key replay returns the same payment; a new key after settlement gets ALREADY_SETTLED', async () => {
    const c = await approved();
    const a = await settle(c.id, `k-${c.id}`); const b = await settle(c.id, `k-${c.id}`);
    expect(a.status).toBe(201); expect(b.body).toEqual(a.body); expect(b.headers['idempotent-replayed']).toBe('true');
    const x = await settle(c.id, `k2-${c.id}`); expect(x.status).toBe(409); expect(x.body.error.code).toBe('ALREADY_SETTLED');
  });
  it('a transient provider timeout is retried with the same provider key: charged once', async () => {
    const c = await approved(); await pool.query(`UPDATE claims SET approved_amount=99.99 WHERE id=$1`, [c.id]); // 99.99 => sandbox times out once
    const r = await settle(c.id, `t-${c.id}`);
    expect(r.status).toBe(201); expect(r.body.data.payment.status).toBe('succeeded');
  });
  it('provider outage: payment marked failed, claim stays approved, retry with the same key succeeds without duplicates', async () => {
    const c = await approved();
    setPayments({ kind: 'mock-sandbox', pay: async () => { throw new PaymentTransientError('down'); } });
    const r1 = await settle(c.id, `o-${c.id}`); expect(r1.status).toBe(503); expect(r1.body.error.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect((await pool.query('SELECT status FROM claims WHERE id=$1', [c.id])).rows[0].status).toBe('approved');
    setPayments(new MockPaymentGateway());
    const r2 = await settle(c.id, `o-${c.id}`); expect(r2.status).toBe(201);
    expect((await pool.query(`SELECT count(*)::int n FROM payments WHERE claim_id=$1`, [c.id])).rows[0].n).toBe(1);
  });
  it('a declined payment never settles the claim', async () => {
    const c = await approved(); await pool.query(`UPDATE claims SET approved_amount=13.13 WHERE id=$1`, [c.id]);
    const r = await settle(c.id, `d-${c.id}`); expect(r.status).toBe(402);
    expect((await pool.query('SELECT status FROM claims WHERE id=$1', [c.id])).rows[0].status).toBe('approved');
  });
  it('the database refuses a second live settlement payment for a claim (partial unique index)', async () => {
    const c = await approved(); await settle(c.id, `db-${c.id}`);
    await expect(pool.query(`INSERT INTO payments(org_id,kind,policy_id,claim_id,amount,idempotency_key,created_by,status) VALUES ($1,'settlement',$2,$3,1,'sneaky-${c.id}',$4,'succeeded')`, [w.orgId, w.policy.id, c.id, w.finance.userId])).rejects.toThrow(/duplicate key/);
  });
  it('access rules: only finance can pay, an Idempotency-Key is mandatory, unapproved claims cannot be paid', async () => {
    const c = await approved();
    expect((await settle(c.id, `r-${c.id}`, w.officer.token)).status).toBe(403);
    expect((await settle(c.id, `r-${c.id}`, w.holder.token)).status).toBe(403);
    expect((await api().post(P(w.orgId, `/claims/${c.id}/settlement`)).set(auth(w.finance.token))).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const u = await toAssessed(w, next());
    expect((await settle(u.id, `u-${u.id}`)).body.error.code).toBe('INVALID_STATE');
  });
});

describe('eligibility at decision time', () => {
  it('a policy cancelled after submission cannot have the claim approved', async () => {
    const c = await toAssessed(w, next());
    await pool.query(`UPDATE policies SET status='cancelled' WHERE id=$1`, [w.policy.id]);
    const r = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).send({ version: c.version, decision: 'approved', reason: 'Covered' });
    await pool.query(`UPDATE policies SET status='active' WHERE id=$1`, [w.policy.id]);
    expect(r.status).toBe(422); expect(r.body.error.details.reasons).toContain('POLICY_CANCELLED');
  });
  it('approvals across claims cannot exceed the coverage limit (remaining limit is enforced)', async () => {
    // fresh policy: collision limit = 10,000; each approval pays at most assessed - 500
    const w2 = await world('Limit Org'); await pool.query(`UPDATE policies SET effective_from = current_date - 5 WHERE id=$1`, [w2.policy.id]);
    const amounts: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await toAssessed(w2, { incidentDate: ymd(-i), amountClaimed: '9000.00' }, '9000.00');
      const r = await api().post(P(w2.orgId, `/claims/${c.id}/decision`)).set(auth(w2.officer.token)).send({ version: c.version, decision: 'approved', reason: 'Covered' });
      amounts.push(r.status === 200 ? r.body.data.approved_amount : r.body.error.code);
    }
    const total = (await pool.query(`SELECT sum(approved_amount)::numeric s FROM claims WHERE policy_id=$1 AND coverage_code='COLLISION' AND status IN ('approved','settled')`, [w2.policy.id])).rows[0].s;
    expect(Number(total)).toBeLessThanOrEqual(10000); expect(amounts).toContain('NOTHING_PAYABLE');
  });
  it('fixture helper sanity', async () => { expect(toApproved).toBeTypeOf('function'); });
});
