// Assessments 07 + 12: claims workflow, eligibility (expiry, coverage boundaries, exclusions), duplicates, evidence, appeals.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { checkEligibility, maxPayout } from '../src/domain/eligibility';
import golden from '../../rules/golden_claims.json';
import { api, auth, mkClaim, P, resetDb, stopEngineStub, today, toAssessed, upload, world, type World } from './helpers';

let w: World;
beforeAll(async () => { await resetDb(); w = await world('Claims Org'); });
afterAll(async () => { await stopEngineStub(); await pool.end(); });
const post = (path: string, token: string, body: object = {}) => api().post(P(w.orgId, path)).set(auth(token)).send(body);
const ymd = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('eligibility rules (pure, shared golden cases with the Python engine)', () => {
  for (const c of golden.eligibility) it(`golden: ${c.name}`, () => { expect(checkEligibility(c.input as any)).toEqual(c.expected); });
  for (const c of golden.payout) it(`golden payout: ${c.name}`, () => { expect(maxPayout(c.input)).toBe(c.expected); });
});

describe('claim submission', () => {
  it('happy path: submitted, audited, claimant notified through the mock email/SMS sandbox', async () => {
    const r = await mkClaim(w);
    expect(r.status).toBe(201); expect(r.body.data).toMatchObject({ status: 'submitted', coverage_code: 'COLLISION', claimant_user_id: w.holder.userId });
    expect((await pool.query(`SELECT count(*)::int n FROM message_outbox WHERE dedupe_key LIKE $1`, [`claim:${r.body.data.id}:claim_received%`])).rows[0].n).toBe(2);
    expect((await pool.query(`SELECT 1 FROM audit_logs WHERE action='claim.submit' AND resource_id=$1`, [r.body.data.id])).rowCount).toBe(1);
  });
  it('duplicate claim (same policy, coverage, incident date) is rejected with 409', async () => {
    const d = ymd(-1); await pool.query(`UPDATE policies SET effective_from = current_date - 10 WHERE id=$1`, [w.policy.id]);
    expect((await mkClaim(w, { incidentDate: d })).status).toBe(201);
    const dup = await mkClaim(w, { incidentDate: d, amountClaimed: '1234.00' });
    expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE_CLAIM');
  });
  it('coverage boundaries: first day covered, expiry day not covered, before start not covered', async () => {
    await pool.query(`UPDATE policies SET effective_from = current_date - 30, effective_to = current_date - 5 WHERE id=$1`, [w.policy.id]);
    expect((await mkClaim(w, { incidentDate: ymd(-30), cause: 'hail' })).status).toBe(201);                // first day: covered
    const exp = await mkClaim(w, { incidentDate: ymd(-5) });
    expect(exp.status).toBe(422); expect(exp.body.error.details.reasons).toContain('AFTER_EXPIRY');          // expiry day: not covered
    expect((await mkClaim(w, { incidentDate: ymd(-31) })).body.error.details.reasons).toContain('BEFORE_EFFECTIVE_DATE');
    await pool.query(`UPDATE policies SET effective_from = current_date - 10, effective_to = current_date + 355 WHERE id=$1`, [w.policy.id]);
  });
  it('rejects excluded causes, amounts within the deductible, unknown coverage, future and late incidents', async () => {
    expect((await mkClaim(w, { cause: 'racing', incidentDate: ymd(-2) })).body.error.details.reasons).toEqual(['EXCLUDED_CAUSE']);
    expect((await mkClaim(w, { amountClaimed: '500.00', incidentDate: ymd(-3) })).body.error.details.reasons).toEqual(['BELOW_DEDUCTIBLE']);
    expect((await mkClaim(w, { coverageCode: 'FLOOD' })).body.error.details.reasons).toEqual(['COVERAGE_NOT_ON_POLICY']);
    expect((await mkClaim(w, { incidentDate: ymd(2) })).body.error.details.reasons).toContain('FUTURE_INCIDENT');
    const denied = await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='claim.submit' AND outcome='denied'`);
    expect(denied.rows[0].n).toBeGreaterThanOrEqual(4);
  });
  it('validates input (400) and blocks roles that cannot submit (403)', async () => {
    expect((await mkClaim(w, { amountClaimed: 'abc' })).status).toBe(400);
    expect((await mkClaim(w, { incidentDate: '2026-13-45' })).status).toBe(400);
    expect((await mkClaim(w, {}, w.underwriter.token)).status).toBe(403);
    expect((await mkClaim(w, {}, w.finance.token)).status).toBe(403);
  });
});

describe('workflow: completeness, assignment, assessment, decision, appeal', () => {
  it('missing evidence -> incomplete; uploading it returns the claim to the queue', async () => {
    const c = (await mkClaim(w, { incidentDate: ymd(-4), cause: 'pothole' })).body.data;
    const a = await post(`/claims/${c.id}/assign`, w.officer.token, { version: c.version });
    expect(a.body.data.status).toBe('incomplete'); expect(a.body.data.missingDocuments).toEqual(['invoice', 'photo']);
    await upload(w, c.id, 'invoice'); await upload(w, c.id, 'photo');
    const now = (await api().get(P(w.orgId, `/claims/${c.id}`)).set(auth(w.officer.token))).body.data;
    expect(now.status).toBe('submitted'); expect(now.missingDocuments).toEqual([]);
    const b = await post(`/claims/${c.id}/assign`, w.officer.token, { version: now.version });
    expect(b.body.data).toMatchObject({ status: 'under_review', assigned_to: w.officer.userId });
  });
  it('rejects spoofed file types and oversize payloads', async () => {
    const c = (await mkClaim(w, { incidentDate: ymd(-6), cause: 'vandalism' })).body.data;
    const fake = await upload(w, c.id, 'invoice', w.holder.token, Buffer.from('MZ executable').toString('base64'), 'application/pdf');
    expect(fake.status).toBe(422); expect(fake.body.error.code).toBe('CONTENT_MISMATCH');
    expect((await upload(w, c.id, 'invoice', w.holder.token, 'A'.repeat(3_000_000))).status).toBe(400);
  });
  it('decision requires an assessment, caps the payout at assessment minus deductible, and is stale-version safe', async () => {
    const c = (await mkClaim(w, { incidentDate: ymd(-7), cause: 'storm' })).body.data;
    await upload(w, c.id, 'invoice'); await upload(w, c.id, 'photo');
    const a = (await post(`/claims/${c.id}/assign`, w.officer.token, { version: c.version })).body.data;
    expect((await post(`/claims/${c.id}/decision`, w.officer.token, { version: a.version, decision: 'approved', reason: 'okay' })).body.error.code).toBe('ASSESSMENT_REQUIRED');
    expect((await post(`/claims/${c.id}/assessment`, w.officer2.token, { recommendation: 'approve', assessedAmount: '100' })).status).toBe(403); // not the assignee
    await post(`/claims/${c.id}/assessment`, w.officer.token, { recommendation: 'approve', assessedAmount: '2800.00' });
    const over = await post(`/claims/${c.id}/decision`, w.officer.token, { version: a.version, decision: 'approved', amount: '2500.00', reason: 'too much' });
    expect(over.status).toBe(422); expect(over.body.error.details.maxPayable).toBe('2300.00');
    expect((await post(`/claims/${c.id}/decision`, w.officer.token, { version: a.version - 1, decision: 'approved', reason: 'stale' })).status).toBe(409);
    const ok = await post(`/claims/${c.id}/decision`, w.officer.token, { version: a.version, decision: 'approved', reason: 'Covered storm damage' });
    expect(ok.body.data).toMatchObject({ status: 'approved', approved_amount: '2300.00' });
  });
  it('appeal: only the claimant, only once, decided by a different officer (four-eyes)', async () => {
    const c = await toAssessed(w, { incidentDate: ymd(-8), cause: 'flood_damage' });
    const rej = (await post(`/claims/${c.id}/decision`, w.officer.token, { version: c.version, decision: 'rejected', reason: 'Damage pre-existing per photos' })).body.data;
    expect(rej.status).toBe('rejected');
    expect((await post(`/claims/${c.id}/appeal`, w.agent.token, { reason: 'Please reconsider this claim' })).status).toBe(403);
    const ap = await post(`/claims/${c.id}/appeal`, w.holder.token, { reason: 'Photos were taken the same day, see invoice date' });
    expect(ap.body.data.status).toBe('appealed');
    expect((await post(`/claims/${c.id}/appeal`, w.holder.token, { reason: 'Second appeal attempt here' })).status).toBe(422);
    expect((await post(`/claims/${c.id}/decision`, w.officer.token, { version: ap.body.data.version, decision: 'approved', reason: 'x'.repeat(5) })).status).toBe(403);
    const up = await post(`/claims/${c.id}/decision`, w.officer2.token, { version: ap.body.data.version, decision: 'approved', reason: 'Appeal upheld after review' });
    expect(up.body.data.status).toBe('approved');
    const tl = (await api().get(P(w.orgId, `/claims/${c.id}/timeline`)).set(auth(w.holder.token))).body.data.map((e: any) => e.action);
    expect(tl).toEqual(expect.arrayContaining(['claim.submit', 'claim.assign', 'claim.assess', 'claim.reject', 'claim.appeal', 'claim.approve']));
  });
  it('the DB trigger blocks illegal transitions even if application code is bypassed', async () => {
    const c = (await mkClaim(w, { incidentDate: ymd(-9), cause: 'fire' })).body.data;
    await expect(pool.query(`UPDATE claims SET status='settled', settled_at=now() WHERE id=$1`, [c.id])).rejects.toThrow(/invalid claim status transition/);
    expect(today()).toBeTruthy();
  });
});
