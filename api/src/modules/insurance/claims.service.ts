// Claims workflow engine: submission (eligibility), completeness, assignment, assessment, decision, appeal, settlement.
// CAPSTONE guarantees: a claim can never be approved twice (row lock + state check + UNIQUE(claim_id, stage)) and never be paid
// twice (row lock + partial unique index on settlement payments + Idempotency-Key + idempotent provider key).
import { z } from 'zod';
import { onCommit, pool, tx, type Db } from '../../db/pool';
import { claimScope } from '../../domain/access';
import { canTransition, type ClaimStatus } from '../../domain/claimStatus';
import { APPEAL_WINDOW_DAYS, checkEligibility, maxPayout, toCents } from '../../domain/eligibility';
import { sendMessage } from '../../integrations/messaging';
import { getPayments, payWithRetry } from '../../integrations/payments';
import { audit } from '../../lib/audit';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import { publishOrgEvent } from '../../realtime/bus';
import { scheduleIndex } from '../ai/indexer';
import { addDays, isoDate, money, ref, today, uuid, type Actor } from './common';

export const submitSchema = z.object({ policyId: uuid, coverageCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/), cause: z.string().regex(/^[a-z_]{2,40}$/), incidentDate: isoDate, amountClaimed: money, description: z.string().trim().max(5000).default('') }).strict();
export const assignSchema = z.object({ version: z.number().int().min(1), assigneeId: uuid.optional() }).strict();
export const assessSchema = z.object({ recommendation: z.enum(['approve', 'reject']), assessedAmount: money, notes: z.string().trim().max(4000).default('') }).strict();
export const decideSchema = z.object({ version: z.number().int().min(1), decision: z.enum(['approved', 'rejected']), amount: money.optional(), reason: z.string().trim().min(3).max(2000) }).strict();
export const appealSchema = z.object({ reason: z.string().trim().min(10).max(2000) }).strict();
export const listSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), status: z.string().max(20).optional(), assignedToMe: z.enum(['true', 'false']).optional(), q: z.string().max(60).optional() });

const event = (db: Db, a: Actor, claim: any, action: string, metadata: object = {}) => {
  onCommit(db, () => publishOrgEvent(a.orgId, { type: action, claimId: claim.id }));
  onCommit(db, () => scheduleIndex(a.orgId, 'claim', claim.id));
  return audit(db, { orgId: a.orgId, actorId: a.userId, action, resourceType: 'claim', resourceId: claim.id, requestId: a.requestId, metadata: { status: claim.status, ...metadata } });
};
const notifyClaimant = async (db: Db, a: Actor, claim: any, template: string) => {
  const u = (await db.query('SELECT email FROM users WHERE id=$1', [claim.claimant_user_id])).rows[0];
  if (u) { await sendMessage(db, { orgId: a.orgId, channel: 'email', to: u.email, template, dedupeKey: `claim:${claim.id}:${template}:v${claim.version}` }); await sendMessage(db, { orgId: a.orgId, channel: 'sms', to: '+10000000000', template, dedupeKey: `claim:${claim.id}:${template}:v${claim.version}:sms` }); }
};

export async function loadClaim(a: Actor, id: string, db: Db = pool, lock = false) {
  if (!uuid.safeParse(id).success) throw notFound('Claim');
  const p: unknown[] = [a.orgId, id];
  const r = (await db.query(`SELECT c.* FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1 AND c.id=$2${claimScope(a.role, a.userId, p)}${lock ? ' FOR UPDATE OF c' : ''}`, p)).rows[0];
  if (!r) throw notFound('Claim'); return r;
}
async function move(db: Db, claim: any, to: ClaimStatus, set: Record<string, unknown> = {}) {
  if (!canTransition(claim.status, to)) throw new AppError(422, 'INVALID_TRANSITION', `Cannot move a claim from ${claim.status} to ${to}`);
  const cols = Object.keys(set); const params: unknown[] = [claim.id, claim.version, to, ...cols.map((k) => set[k])];
  const r = (await db.query(`UPDATE claims SET status=$3, ${cols.map((k, i) => `${k}=$${i + 4}, `).join('')}version=version+1, updated_at=now() WHERE id=$1 AND version=$2 RETURNING *`, params)).rows[0];
  if (!r) throw conflict('VERSION_CONFLICT', 'This claim was changed by someone else. Reload and try again.');
  return r;
}
const checkVersion = (claim: any, version: number) => { if (claim.version !== version) throw conflict('VERSION_CONFLICT', 'This claim was changed by someone else. Reload and try again.', { currentVersion: claim.version }); };
async function missingDocs(db: Db, claim: any): Promise<string[]> {
  const req = (await db.query('SELECT required_docs FROM policy_coverages WHERE policy_id=$1 AND code=$2', [claim.policy_id, claim.coverage_code])).rows[0]?.required_docs ?? [];
  const have = new Set((await db.query('SELECT DISTINCT doc_type FROM claim_documents WHERE claim_id=$1 AND deleted_at IS NULL', [claim.id])).rows.map((r) => r.doc_type));
  return (req as string[]).filter((d) => !have.has(d));
}

export const claimsService = {
  async submit(a: Actor, v: z.infer<typeof submitSchema>) {
    return tx(async (c) => {
      const p: unknown[] = [a.orgId, v.policyId];
      const scope = a.role === 'policyholder' ? (p.push(a.userId), ` AND holder_user_id=$${p.length}`) : a.role === 'agent' ? (p.push(a.userId), ` AND agent_id=$${p.length}`) : '';
      const pol = (await c.query(`SELECT * FROM policies WHERE org_id=$1 AND id=$2${scope} FOR SHARE`, p)).rows[0];
      if (!pol) throw notFound('Policy');
      const cov = (await c.query('SELECT code, limit_amount, deductible, exclusions FROM policy_coverages WHERE policy_id=$1 AND code=$2', [pol.id, v.coverageCode])).rows[0];
      const elig = checkEligibility({ policyStatus: pol.status, effectiveFrom: pol.effective_from, effectiveTo: pol.effective_to, incidentDate: v.incidentDate, reportedDate: today(), cause: v.cause, amountClaimed: v.amountClaimed,
        coverage: cov ? { code: cov.code, limit: cov.limit_amount, deductible: cov.deductible, exclusions: cov.exclusions } : null });
      if (!elig.eligible) {
        await audit(pool, { orgId: a.orgId, actorId: a.userId, action: 'claim.submit', resourceType: 'policy', resourceId: pol.id, requestId: a.requestId, outcome: 'denied', metadata: { reasons: elig.reasons } });
        throw new AppError(422, 'NOT_ELIGIBLE', 'The claim is not eligible under this policy', { reasons: elig.reasons });
      }
      let claim;
      try {
        claim = (await c.query(`INSERT INTO claims(org_id,claim_number,policy_id,claimant_user_id,coverage_code,cause,incident_date,amount_claimed,description) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [a.orgId, ref('CLM'), pol.id, pol.holder_user_id ?? a.userId, v.coverageCode, v.cause, v.incidentDate, v.amountClaimed, v.description])).rows[0];
      } catch (e: any) { if (e.code === '23505' && String(e.constraint).includes('duplicate')) throw conflict('DUPLICATE_CLAIM', 'A claim for this policy, coverage and incident date already exists'); throw e; }
      await event(c, a, claim, 'claim.submit', { amountClaimed: v.amountClaimed });
      await notifyClaimant(c, a, claim, 'claim_received');
      return claim;
    });
  },

  async list(a: Actor, q: z.infer<typeof listSchema>) {
    const p: unknown[] = [a.orgId]; let w = `c.org_id=$1${claimScope(a.role, a.userId, p)}`;
    if (q.status) { p.push(q.status); w += ` AND c.status::text=$${p.length}`; }
    if (q.assignedToMe === 'true') { p.push(a.userId); w += ` AND c.assigned_to=$${p.length}`; }
    if (q.q) { p.push(q.q.replace(/[%_\\]/g, '\\$&')); w += ` AND (c.claim_number ILIKE '%'||$${p.length}||'%' OR p.policy_number ILIKE '%'||$${p.length}||'%')`; }
    const from = 'FROM claims c JOIN policies p ON p.id=c.policy_id JOIN insured_parties i ON i.id=p.insured_id';
    const rows = (await pool.query(`SELECT c.*, p.policy_number, i.full_name AS insured_name ${from} WHERE ${w} ORDER BY c.created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, p)).rows;
    return { data: rows, meta: { page: q.page, limit: q.limit, total: (await pool.query(`SELECT count(*)::int n ${from} WHERE ${w}`, p)).rows[0].n } };
  },

  async get(a: Actor, id: string) {
    const c = await loadClaim(a, id);
    const [pol, docs, asm, dec, app, pay, missing] = await Promise.all([
      pool.query('SELECT policy_number, effective_from, effective_to, status FROM policies WHERE id=$1', [c.policy_id]),
      pool.query('SELECT id, doc_type, filename, content_type, size_bytes, uploader_id, created_at FROM claim_documents WHERE claim_id=$1 AND deleted_at IS NULL ORDER BY created_at', [c.id]),
      pool.query('SELECT * FROM claim_assessments WHERE claim_id=$1 ORDER BY created_at', [c.id]),
      pool.query('SELECT * FROM claim_decisions WHERE claim_id=$1 ORDER BY created_at', [c.id]),
      pool.query('SELECT * FROM appeals WHERE claim_id=$1', [c.id]),
      pool.query(`SELECT id, amount, status, provider, provider_ref, created_at FROM payments WHERE claim_id=$1 ORDER BY created_at`, [c.id]),
      missingDocs(pool, c),
    ]);
    const canDocs = ['admin', 'claims_officer', 'finance_officer', 'policyholder'].includes(a.role);
    return { ...c, policy: pol.rows[0], documents: canDocs ? docs.rows : [], documentsHidden: !canDocs, missingDocuments: missing, assessments: asm.rows, decisions: dec.rows, appeal: app.rows[0] ?? null, payments: pay.rows };
  },

  /** Completeness check + assignment: complete => under_review (assigned); incomplete => incomplete with the missing list. */
  async assign(a: Actor, id: string, v: z.infer<typeof assignSchema>) {
    return tx(async (c) => {
      const claim = await loadClaim(a, id, c, true); checkVersion(claim, v.version);
      const assignee = v.assigneeId ?? a.userId;
      const role = (await c.query('SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2', [a.orgId, assignee])).rows[0]?.role;
      if (role !== 'claims_officer') throw new AppError(422, 'INVALID_ASSIGNEE', 'Claims can only be assigned to a claims officer');
      const missing = await missingDocs(c, claim);
      const upd = missing.length ? await move(c, claim, 'incomplete') : await move(c, claim, 'under_review', { assigned_to: assignee });
      await event(c, a, upd, missing.length ? 'claim.incomplete' : 'claim.assign', { assignee, missing });
      if (missing.length) await notifyClaimant(c, a, upd, 'claim_documents_missing');
      return { ...upd, missingDocuments: missing };
    });
  },

  async assess(a: Actor, id: string, v: z.infer<typeof assessSchema>) {
    return tx(async (c) => {
      const claim = await loadClaim(a, id, c, true);
      if (!['under_review', 'appealed'].includes(claim.status)) throw new AppError(422, 'INVALID_STATE', `Claims can be assessed only under review or on appeal (claim is ${claim.status})`);
      if (claim.status === 'under_review' && claim.assigned_to !== a.userId) throw forbidden('Only the assigned claims officer can assess this claim');
      if (toCents(v.assessedAmount) > toCents(claim.amount_claimed)) throw new AppError(422, 'ASSESSED_ABOVE_CLAIMED', 'Assessed amount cannot exceed the amount claimed');
      const row = (await c.query('INSERT INTO claim_assessments(org_id,claim_id,assessor_id,recommendation,assessed_amount,notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [a.orgId, claim.id, a.userId, v.recommendation, v.assessedAmount, v.notes])).rows[0];
      await event(c, a, claim, 'claim.assess', { recommendation: v.recommendation, assessedAmount: v.assessedAmount });
      return row;
    });
  },

  /** CAPSTONE: exactly-once decision per stage. Eligibility is re-checked at decision time (policy may have been cancelled). */
  async decide(a: Actor, id: string, v: z.infer<typeof decideSchema>) {
    return tx(async (c) => {
      const claim = await loadClaim(a, id, c, true);                 // concurrent approvals queue on this row lock
      if (['approved', 'settled'].includes(claim.status)) throw conflict('ALREADY_DECIDED', 'This claim has already been approved');
      checkVersion(claim, v.version);
      const stage = claim.status === 'appealed' ? 'appeal' : 'initial';
      if (claim.status !== 'under_review' && claim.status !== 'appealed') throw new AppError(422, 'INVALID_STATE', `Claim is ${claim.status} and cannot be decided`);
      const asm = (await c.query('SELECT * FROM claim_assessments WHERE claim_id=$1 ORDER BY created_at DESC LIMIT 1', [claim.id])).rows[0];
      if (!asm) throw new AppError(422, 'ASSESSMENT_REQUIRED', 'An assessment must be recorded before a decision');
      if (stage === 'appeal') {
        const first = (await c.query(`SELECT decided_by FROM claim_decisions WHERE claim_id=$1 AND stage='initial'`, [claim.id])).rows[0];
        if (first?.decided_by === a.userId) throw forbidden('An appeal must be decided by a different officer than the original decision (four-eyes)');
      }
      let amount = '0.00';
      if (v.decision === 'approved') {
        const pol = (await c.query('SELECT * FROM policies WHERE id=$1', [claim.policy_id])).rows[0];
        const cov = (await c.query('SELECT * FROM policy_coverages WHERE policy_id=$1 AND code=$2', [claim.policy_id, claim.coverage_code])).rows[0];
        const elig = checkEligibility({ policyStatus: pol.status, effectiveFrom: pol.effective_from, effectiveTo: pol.effective_to, incidentDate: claim.incident_date, reportedDate: String(claim.created_at.toISOString()).slice(0, 10), cause: claim.cause, amountClaimed: claim.amount_claimed, coverage: { code: cov.code, limit: cov.limit_amount, deductible: cov.deductible, exclusions: cov.exclusions } });
        if (!elig.eligible) throw new AppError(422, 'NOT_ELIGIBLE', 'The claim is no longer eligible', { reasons: elig.reasons });
        const paid = (await c.query(`SELECT COALESCE(sum(approved_amount),0)::text s FROM claims WHERE policy_id=$1 AND coverage_code=$2 AND id<>$3 AND status IN ('approved','settled')`, [claim.policy_id, claim.coverage_code, claim.id])).rows[0].s;
        const cap = maxPayout({ assessed: asm.assessed_amount, deductible: cov.deductible, limit: cov.limit_amount, alreadyPaid: paid });
        amount = v.amount ?? cap;
        if (toCents(amount) > toCents(cap)) throw new AppError(422, 'EXCEEDS_PAYABLE', `Approved amount exceeds the payable maximum of ${cap} (assessment minus deductible, within remaining limit)`, { maxPayable: cap });
        if (toCents(amount) <= 0) throw new AppError(422, 'NOTHING_PAYABLE', 'Nothing is payable after deductible and limits');
      }
      try { await c.query('INSERT INTO claim_decisions(org_id,claim_id,stage,decision,amount,reason,decided_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [a.orgId, claim.id, stage, v.decision, amount, v.reason, a.userId]); }
      catch (e: any) { if (e.code === '23505') throw conflict('ALREADY_DECIDED', 'A decision has already been recorded for this claim'); throw e; }
      const upd = await move(c, claim, v.decision, { approved_amount: v.decision === 'approved' ? amount : null, decided_at: new Date() });
      if (stage === 'appeal') await c.query('UPDATE appeals SET outcome=$2 WHERE claim_id=$1', [claim.id, v.decision === 'approved' ? 'upheld' : 'dismissed']);
      await event(c, a, upd, `claim.${v.decision === 'approved' ? 'approve' : 'reject'}`, { stage, amount, reason: v.reason });
      await notifyClaimant(c, a, upd, `claim_${v.decision}`);
      return upd;
    });
  },

  async appeal(a: Actor, id: string, v: z.infer<typeof appealSchema>) {
    return tx(async (c) => {
      const claim = await loadClaim(a, id, c, true);
      if (claim.claimant_user_id !== a.userId) throw forbidden('Only the claimant can appeal');
      if (claim.status !== 'rejected') throw new AppError(422, 'INVALID_STATE', 'Only rejected claims can be appealed');
      if (today() > addDays(new Date(claim.decided_at).toISOString().slice(0, 10), APPEAL_WINDOW_DAYS)) throw new AppError(422, 'APPEAL_WINDOW_CLOSED', `Appeals must be filed within ${APPEAL_WINDOW_DAYS} days of the decision`);
      try { await c.query('INSERT INTO appeals(org_id,claim_id,reason,filed_by) VALUES ($1,$2,$3,$4)', [a.orgId, claim.id, v.reason, a.userId]); }
      catch (e: any) { if (e.code === '23505') throw conflict('ALREADY_APPEALED', 'This claim has already been appealed once'); throw e; }
      const upd = await move(c, claim, 'appealed');
      await event(c, a, upd, 'claim.appeal');
      return upd;
    });
  },

  /** CAPSTONE: settlement is paid at most once. Step 1 reserves (pending payment, under row lock); step 2 calls the provider with an
   * idempotent key; step 3 records the result. A crash between steps leaves a 'pending' payment that blocks double payment. */
  async settle(a: Actor, id: string, idemKey: string) {
    const key = `settle-${idemKey}`;
    const pay = await tx(async (c) => {
      const claim = await loadClaim(a, id, c, true);
      if (claim.status === 'settled') throw conflict('ALREADY_SETTLED', 'This claim has already been paid');
      if (claim.status !== 'approved') throw new AppError(422, 'INVALID_STATE', `Only approved claims can be settled (claim is ${claim.status})`);
      const open = (await c.query(`SELECT id, idempotency_key FROM payments WHERE claim_id=$1 AND kind='settlement' AND status<>'failed'`, [claim.id])).rows[0];
      if (open && open.idempotency_key !== key) throw conflict('SETTLEMENT_IN_PROGRESS', 'A settlement payment for this claim is already in progress');
      return (await c.query(`INSERT INTO payments(org_id,kind,policy_id,claim_id,amount,idempotency_key,created_by) VALUES ($1,'settlement',$2,$3,$4,$5,$6)
        ON CONFLICT (org_id, idempotency_key) DO UPDATE SET status='pending', updated_at=now() WHERE payments.status IN ('failed','pending') RETURNING *`, [a.orgId, claim.policy_id, claim.id, claim.approved_amount, key, a.userId])).rows[0];
    });
    if (!pay) throw conflict('SETTLEMENT_IN_PROGRESS', 'A settlement payment for this claim is already in progress');
    let result: { providerRef: string; status: 'succeeded' | 'failed' };
    try { result = await payWithRetry({ idempotencyKey: key, amount: pay.amount, kind: 'settlement', reference: pay.id }); }
    catch { await pool.query(`UPDATE payments SET status='failed', updated_at=now() WHERE id=$1`, [pay.id]); throw new AppError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is unavailable. Retry with the same Idempotency-Key.'); }
    return tx(async (c) => {
      const claim = (await c.query('SELECT * FROM claims WHERE id=$1 FOR UPDATE', [id])).rows[0];
      await c.query(`UPDATE payments SET status=$2, provider_ref=$3, provider=$4, updated_at=now() WHERE id=$1`, [pay.id, result.status, result.providerRef, getPayments().kind]);
      if (result.status !== 'succeeded') {
        await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'claim.settle', resourceType: 'claim', resourceId: id, requestId: a.requestId, outcome: 'failure', metadata: { paymentId: pay.id } });
        return { declined: true as const, claim };
      }
      const upd = claim.status === 'settled' ? claim : await move(c, claim, 'settled', { settled_at: new Date() });
      await event(c, a, upd, 'claim.settle', { paymentId: pay.id, amount: pay.amount, providerRef: result.providerRef });
      await notifyClaimant(c, a, upd, 'claim_settled');
      return { declined: false as const, claim: upd, payment: { ...pay, status: result.status, provider_ref: result.providerRef } };
    }).then((r) => { if (r.declined) throw new AppError(402, 'PAYMENT_DECLINED', 'The payment sandbox declined the settlement. Retry with a new Idempotency-Key after fixing the cause.'); return r; });
  },

  async timeline(a: Actor, id: string) {
    const c = await loadClaim(a, id);
    return (await pool.query(`SELECT l.id, l.action, l.outcome, l.created_at, l.metadata, u.name AS actor_name FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id WHERE l.org_id=$1 AND l.resource_type='claim' AND l.resource_id=$2 ORDER BY l.id`, [a.orgId, c.id])).rows;
  },
};
