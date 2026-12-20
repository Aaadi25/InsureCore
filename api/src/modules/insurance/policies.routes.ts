// Quotes (rated by the Python engine), underwriting referrals, policy issue, renewal, endorsements, premium payments.
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx, type Db } from '../../db/pool';
import { policyScope, quoteScope } from '../../domain/access';
import { getPayments, payWithRetry } from '../../integrations/payments';
import { sendMessage } from '../../integrations/messaging';
import { audit } from '../../lib/audit';
import { idempotent } from '../../lib/idempotency';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors';
import { asyncH, body, query, requirePermission, validate } from '../../middleware/core';
import { loadInsured, presentInsured } from './catalog.routes';
import { actor, addDays, addMonths, ageOn, idParam, isoDate, money, pageSchema, ref, today, uuid, type Actor } from './common';
import { rateQuote } from './engine.client';

const RISK = {
  motor: z.object({ vehicleAgeYears: z.number().int().min(0).max(30), annualKm: z.number().int().min(0).max(200000) }).strict(),
  home: z.object({ construction: z.enum(['brick', 'wood']), floodZone: z.boolean() }).strict(),
  health: z.object({ smoker: z.boolean() }).strict(),
  travel: z.object({ destinationRisk: z.enum(['low', 'medium', 'high']) }).strict(),
} as const;
export const quoteSchema = z.object({ insuredId: uuid, productId: uuid, sumInsured: money, termMonths: z.union([z.literal(6), z.literal(12)]), risk: z.record(z.string(), z.unknown()) }).strict();
const listSchema = pageSchema.extend({ status: z.string().max(20).optional() });

export const policyRoutes = Router({ mergeParams: true });

const claimsHistory = async (db: Db, orgId: string, insuredId: string) =>
  (await db.query(`SELECT count(*)::int n FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1 AND p.insured_id=$2 AND c.status IN ('approved','settled')`, [orgId, insuredId])).rows[0].n as number;

// ---------- quotes ----------
policyRoutes.post('/quotes', requirePermission('quote:create'), validate(quoteSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof quoteSchema>>(req);
  const insured = await loadInsured(a, v.insuredId);
  const product = (await pool.query('SELECT * FROM products WHERE org_id=$1 AND id=$2 AND active', [a.orgId, v.productId])).rows[0];
  if (!product) throw notFound('Product');
  const risk = RISK[product.line as keyof typeof RISK].safeParse(v.risk);
  if (!risk.success) throw new AppError(400, 'VALIDATION_ERROR', `Invalid risk details for a ${product.line} product`, risk.error.issues.map((i) => ({ path: `risk.${i.path.join('.')}`, message: i.message })));
  const engine = await rateQuote({ line: product.line, rule_version: product.rule_version, sum_insured: v.sumInsured, term_months: v.termMonths, age: ageOn(insured.date_of_birth, today()), risk: risk.data, claims_history: await claimsHistory(pool, a.orgId, insured.id) }, a.requestId);
  const q = await tx(async (c) => {
    const row = (await c.query(`INSERT INTO quotes(org_id,insured_id,product_id,created_by,sum_insured,term_months,risk,premium,breakdown,rule_version,status,referral_reason,valid_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [a.orgId, insured.id, product.id, a.userId, v.sumInsured, v.termMonths, risk.data, engine.premium, engine.breakdown, engine.rule_version, engine.decision, engine.reasons.join('; ') || null, addDays(today(), 30)])).rows[0];
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'quote.create', resourceType: 'quote', resourceId: row.id, requestId: a.requestId, metadata: { decision: engine.decision, ruleVersion: engine.rule_version, premium: engine.premium } });
    return row;
  });
  res.status(201).json({ data: q });
}));
policyRoutes.get('/quotes', requirePermission('quote:read'), validate(listSchema, 'query'), asyncH(async (req, res) => {
  const a = actor(req); const q = query<z.infer<typeof listSchema>>(req); const p: unknown[] = [a.orgId];
  let w = `q.org_id=$1${quoteScope(a.role, a.userId, p)}`; if (q.status) { p.push(q.status); w += ` AND q.status::text=$${p.length}`; }
  const from = 'FROM quotes q JOIN insured_parties i ON i.id=q.insured_id JOIN products pr ON pr.id=q.product_id';
  const rows = (await pool.query(`SELECT q.*, i.full_name AS insured_name, pr.name AS product_name, pr.line ${from} WHERE ${w} ORDER BY q.created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, p)).rows;
  res.json({ data: rows, meta: { page: q.page, limit: q.limit, total: (await pool.query(`SELECT count(*)::int n ${from} WHERE ${w}`, p)).rows[0].n } });
}));
async function loadQuote(a: Actor, id: string, db: Db = pool, lock = false) {
  const p: unknown[] = [a.orgId, id];
  const r = (await db.query(`SELECT q.* FROM quotes q JOIN insured_parties i ON i.id=q.insured_id WHERE q.org_id=$1 AND q.id=$2${quoteScope(a.role, a.userId, p)}${lock ? ' FOR UPDATE OF q' : ''}`, p)).rows[0];
  if (!r) throw notFound('Quote'); return r;
}
// Underwriter decision on a referred quote (traceable approval: who, when, why in the audit log)
policyRoutes.post('/quotes/:id/underwrite', requirePermission('quote:underwrite'), validate(z.object({ decision: z.enum(['accept', 'decline']), reason: z.string().trim().min(3).max(500) }).strict()), asyncH(async (req, res) => {
  const a = actor(req); const v = body<{ decision: 'accept' | 'decline'; reason: string }>(req);
  const q = await tx(async (c) => {
    const cur = await loadQuote(a, idParam(req, 'id', 'Quote'), c, true);
    if (cur.status !== 'referred') throw conflict('INVALID_STATE', `Only referred quotes can be underwritten (quote is ${cur.status})`);
    const row = (await c.query(`UPDATE quotes SET status=$3, underwriter_id=$4, version=version+1 WHERE org_id=$1 AND id=$2 RETURNING *`, [a.orgId, cur.id, v.decision === 'accept' ? 'quoted' : 'declined', a.userId])).rows[0];
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: `quote.underwrite.${v.decision}`, resourceType: 'quote', resourceId: cur.id, requestId: a.requestId, metadata: { reason: v.reason } });
    return row;
  });
  res.json({ data: q });
}));

// ---------- policies ----------
async function snapshotAndIssue(c: Db, a: Actor, q: any, effectiveFrom: string, renewedFrom: string | null) {
  const insured = (await c.query('SELECT * FROM insured_parties WHERE org_id=$1 AND id=$2', [a.orgId, q.insured_id])).rows[0];
  if (insured.kyc_status !== 'verified') throw new AppError(422, 'KYC_REQUIRED', 'Identity verification must pass before a policy can be issued');
  const creatorRole = (await c.query('SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2', [a.orgId, q.created_by])).rows[0]?.role;
  let pol;
  try {
    pol = (await c.query(`INSERT INTO policies(org_id,policy_number,quote_id,insured_id,product_id,holder_user_id,agent_id,effective_from,effective_to,sum_insured,premium,rule_version,renewed_from)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [a.orgId, ref('POL'), q.id, q.insured_id, q.product_id, insured.user_id, creatorRole === 'agent' ? q.created_by : null, effectiveFrom, addMonths(effectiveFrom, q.term_months), q.sum_insured, q.premium, q.rule_version, renewedFrom])).rows[0];
  } catch (e: any) {
    if (e.code === '23505' && String(e.constraint).includes('quote_id')) throw conflict('ALREADY_ISSUED', 'A policy was already issued for this quote');
    if (e.code === '23505' && String(e.constraint).includes('renewed_from')) throw conflict('ALREADY_RENEWED', 'This policy was already renewed');
    throw e;
  }
  await c.query(`INSERT INTO policy_coverages(org_id,policy_id,code,name,limit_amount,deductible,exclusions,required_docs)
    SELECT $1,$2,code,name,round($3::numeric * limit_ratio, 2),deductible,exclusions,required_docs FROM coverages WHERE org_id=$1 AND product_id=$4`, [a.orgId, pol.id, q.sum_insured, q.product_id]);
  await c.query(`INSERT INTO premiums(org_id,policy_id,reason,amount,due_date) VALUES ($1,$2,$3,$4,$5)`, [a.orgId, pol.id, renewedFrom ? 'renewal' : 'issue', q.premium, effectiveFrom]);
  await c.query(`UPDATE quotes SET status='accepted', version=version+1 WHERE id=$1`, [q.id]);
  await audit(c, { orgId: a.orgId, actorId: a.userId, action: renewedFrom ? 'policy.renew' : 'policy.issue', resourceType: 'policy', resourceId: pol.id, requestId: a.requestId, metadata: { quoteId: q.id, premium: q.premium, ruleVersion: q.rule_version } });
  await sendMessage(c, { orgId: a.orgId, channel: 'email', to: insured.email, template: renewedFrom ? 'policy_renewed' : 'policy_issued', dedupeKey: `policy:${pol.id}:issued` });
  return pol;
}
policyRoutes.post('/policies', requirePermission('quote:create'), validate(z.object({ quoteId: uuid, effectiveFrom: isoDate.optional() }).strict()), asyncH(async (req, res) => {
  const a = actor(req); const v = body<{ quoteId: string; effectiveFrom?: string }>(req);
  if (!['agent', 'underwriter', 'policyholder'].includes(a.role)) throw forbidden();
  const eff = v.effectiveFrom ?? today();
  if (eff < today() || eff > addDays(today(), 60)) throw new AppError(422, 'INVALID_EFFECTIVE_DATE', 'effectiveFrom must be between today and 60 days ahead');
  const pol = await tx(async (c) => {
    const q = await loadQuote(a, v.quoteId, c, true);  // row lock: concurrent issue of the same quote serialises here
    if (q.status === 'accepted') throw conflict('ALREADY_ISSUED', 'A policy was already issued for this quote');
    if (q.status !== 'quoted') throw new AppError(422, 'QUOTE_NOT_ISSUABLE', `Quote is ${q.status}${q.status === 'referred' ? ' and needs underwriter approval' : ''}`);
    if (q.valid_until < today()) throw new AppError(422, 'QUOTE_EXPIRED', 'Quote has expired; request a new quote');
    return snapshotAndIssue(c, a, q, eff, null);
  });
  res.status(201).json({ data: pol });
}));
const listPolicies = async (a: Actor, q: z.infer<typeof listSchema>) => {
  const p: unknown[] = [a.orgId]; let w = `p.org_id=$1${policyScope(a.role, a.userId, p)}`;
  if (q.status === 'expired') w += ` AND p.effective_to <= current_date`; else if (q.status) { p.push(q.status); w += ` AND p.status::text=$${p.length} AND p.effective_to > current_date`; }
  const from = 'FROM policies p JOIN insured_parties i ON i.id=p.insured_id JOIN products pr ON pr.id=p.product_id';
  const rows = (await pool.query(`SELECT p.*, CASE WHEN p.status='active' AND p.effective_to <= current_date THEN 'expired' ELSE p.status::text END AS effective_status, i.full_name AS insured_name, pr.name AS product_name, pr.line ${from} WHERE ${w} ORDER BY p.created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, p)).rows;
  return { data: rows, meta: { page: q.page, limit: q.limit, total: (await pool.query(`SELECT count(*)::int n ${from} WHERE ${w}`, p)).rows[0].n } };
};
policyRoutes.get('/policies', requirePermission('policy:read'), validate(listSchema, 'query'), asyncH(async (req, res) => { res.json(await listPolicies(actor(req), query(req))); }));
export async function loadPolicy(a: Actor, id: string, db: Db = pool, lock = false) {
  const p: unknown[] = [a.orgId, id];
  const r = (await db.query(`SELECT p.* FROM policies p WHERE p.org_id=$1 AND p.id=$2${policyScope(a.role, a.userId, p)}${lock ? ' FOR UPDATE' : ''}`, p)).rows[0];
  if (!r) throw notFound('Policy'); return r;
}
policyRoutes.get('/policies/:id', requirePermission('policy:read'), asyncH(async (req, res) => {
  const a = actor(req); const pol = await loadPolicy(a, idParam(req, 'id', 'Policy'));
  const [cov, prem, end, ins, prod] = await Promise.all([
    pool.query('SELECT code,name,limit_amount,deductible,exclusions,required_docs FROM policy_coverages WHERE policy_id=$1 ORDER BY code', [pol.id]),
    pool.query('SELECT * FROM premiums WHERE policy_id=$1 ORDER BY created_at', [pol.id]),
    pool.query('SELECT * FROM endorsements WHERE policy_id=$1 ORDER BY created_at', [pol.id]),
    pool.query('SELECT * FROM insured_parties WHERE id=$1', [pol.insured_id]),
    pool.query('SELECT code,name,line FROM products WHERE id=$1', [pol.product_id]),
  ]);
  res.json({ data: { ...pol, effective_status: pol.status === 'active' && pol.effective_to <= today() ? 'expired' : pol.status, product: prod.rows[0], insured: presentInsured(ins.rows[0], a), coverages: cov.rows, premiums: prem.rows, endorsements: end.rows } });
}));
policyRoutes.post('/policies/:id/renew', requirePermission('policy:renew'), asyncH(async (req, res) => {
  const a = actor(req); const id = idParam(req, 'id', 'Policy');
  const old = await loadPolicy(a, id);
  if (old.status === 'cancelled') throw new AppError(422, 'NOT_RENEWABLE', 'Cancelled policies cannot be renewed');
  if (today() < addDays(old.effective_to, -60) || today() > addDays(old.effective_to, 30)) throw new AppError(422, 'OUTSIDE_RENEWAL_WINDOW', 'Renewal is allowed from 60 days before to 30 days after expiry');
  const q0 = (await pool.query('SELECT * FROM quotes WHERE id=$1', [old.quote_id])).rows[0];
  const product = (await pool.query('SELECT * FROM products WHERE id=$1', [old.product_id])).rows[0];
  const insured = (await pool.query('SELECT * FROM insured_parties WHERE id=$1', [old.insured_id])).rows[0];
  const engine = await rateQuote({ line: product.line, rule_version: product.rule_version, sum_insured: old.sum_insured, term_months: q0.term_months, age: ageOn(insured.date_of_birth, old.effective_to), risk: q0.risk, claims_history: await claimsHistory(pool, a.orgId, insured.id) }, a.requestId);
  if (engine.decision !== 'quoted') throw new AppError(422, 'RENEWAL_REFERRED', `Renewal needs underwriting: ${engine.reasons.join('; ')}`);
  const pol = await tx(async (c) => {
    await loadPolicy(a, id, c, true);
    if ((await c.query('SELECT 1 FROM policies WHERE renewed_from=$1', [id])).rowCount) throw conflict('ALREADY_RENEWED', 'This policy was already renewed');
    const q = (await c.query(`INSERT INTO quotes(org_id,insured_id,product_id,created_by,sum_insured,term_months,risk,premium,breakdown,rule_version,status,valid_until) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'quoted',$11) RETURNING *`,
      [a.orgId, old.insured_id, old.product_id, old.agent_id ?? a.userId, old.sum_insured, q0.term_months, q0.risk, engine.premium, engine.breakdown, engine.rule_version, old.effective_to])).rows[0];
    return snapshotAndIssue(c, a, q, old.effective_to, id);
  });
  res.status(201).json({ data: pol });
}));

// ---------- endorsements (maker-checker) ----------
const endorseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sum_insured_change'), effectiveDate: isoDate, changes: z.object({ sumInsured: money }).strict() }).strict(),
  z.object({ kind: z.literal('address_change'), effectiveDate: isoDate, changes: z.object({ address: z.string().trim().min(5).max(300) }).strict() }).strict(),
]);
policyRoutes.post('/policies/:id/endorsements', requirePermission('endorsement:request'), validate(endorseSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof endorseSchema>>(req);
  const pol = await loadPolicy(a, idParam(req, 'id', 'Policy'));
  if (pol.status !== 'active' || pol.effective_to <= today()) throw new AppError(422, 'POLICY_NOT_ACTIVE', 'Only active policies can be endorsed');
  if (v.effectiveDate < pol.effective_from || v.effectiveDate >= pol.effective_to || v.effectiveDate < today()) throw new AppError(422, 'INVALID_EFFECTIVE_DATE', 'Endorsement date must be today or later and inside the policy period');
  // pro-rata premium delta in exact NUMERIC arithmetic: premium * (new/old - 1) * remaining_days / total_days
  const delta = v.kind === 'sum_insured_change'
    ? (await pool.query(`SELECT round($1::numeric * ($2::numeric / $3::numeric - 1) * ($5::date - $4::date) / ($5::date - $6::date), 2) AS d`, [pol.premium, v.changes.sumInsured, pol.sum_insured, v.effectiveDate, pol.effective_to, pol.effective_from])).rows[0].d
    : '0';
  const e = await tx(async (c) => {
    const row = (await c.query(`INSERT INTO endorsements(org_id,policy_id,kind,changes,premium_delta,effective_date,requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [a.orgId, pol.id, v.kind, v.changes, delta, v.effectiveDate, a.userId])).rows[0];
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'endorsement.request', resourceType: 'policy', resourceId: pol.id, requestId: a.requestId, metadata: { endorsementId: row.id, kind: v.kind, premiumDelta: delta } });
    return row;
  });
  res.status(201).json({ data: e });
}));
policyRoutes.post('/endorsements/:id/decision', requirePermission('endorsement:approve'), validate(z.object({ approve: z.boolean(), reason: z.string().trim().min(3).max(500) }).strict()), asyncH(async (req, res) => {
  const a = actor(req); const v = body<{ approve: boolean; reason: string }>(req); const id = idParam(req, 'id', 'Endorsement');
  const out = await tx(async (c) => {
    const e = (await c.query('SELECT * FROM endorsements WHERE org_id=$1 AND id=$2 FOR UPDATE', [a.orgId, id])).rows[0];
    if (!e) throw notFound('Endorsement');
    if (e.status !== 'pending') throw conflict('ALREADY_DECIDED', `Endorsement is already ${e.status}`);
    if (e.requested_by === a.userId) throw forbidden('The requester cannot approve their own endorsement (maker-checker)');
    const row = (await c.query(`UPDATE endorsements SET status=$2, decided_by=$3 WHERE id=$1 RETURNING *`, [id, v.approve ? 'approved' : 'rejected', a.userId])).rows[0];
    if (v.approve && e.kind === 'sum_insured_change') {
      const pol = (await c.query('SELECT * FROM policies WHERE id=$1 FOR UPDATE', [e.policy_id])).rows[0];
      await c.query(`UPDATE policy_coverages SET limit_amount = round(limit_amount * $2::numeric / $3::numeric, 2) WHERE policy_id=$1`, [pol.id, e.changes.sumInsured, pol.sum_insured]);
      await c.query(`UPDATE policies SET sum_insured=$2, premium=premium + $3::numeric, version=version+1 WHERE id=$1`, [pol.id, e.changes.sumInsured, e.premium_delta]);
      if (Number(e.premium_delta) > 0) await c.query(`INSERT INTO premiums(org_id,policy_id,reason,amount,due_date) VALUES ($1,$2,'endorsement',$3,$4)`, [a.orgId, pol.id, e.premium_delta, e.effective_date]);
    }
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: v.approve ? 'endorsement.approve' : 'endorsement.reject', resourceType: 'policy', resourceId: e.policy_id, requestId: a.requestId, metadata: { endorsementId: id, reason: v.reason } });
    return row;
  });
  res.json({ data: out });
}));

// ---------- premium payment (mock payment sandbox, idempotent) ----------
policyRoutes.post('/premiums/:id/pay', requirePermission('premium:pay'), idempotent('premium.pay', { required: true }), asyncH(async (req, res) => {
  const a = actor(req); const id = idParam(req, 'id', 'Premium'); const key = `prem-${req.header('idempotency-key')}`;
  const pay = await tx(async (c) => {
    const pr = (await c.query('SELECT * FROM premiums WHERE org_id=$1 AND id=$2 FOR UPDATE', [a.orgId, id])).rows[0];
    if (!pr) throw notFound('Premium');
    await loadPolicy(a, pr.policy_id, c);
    if (pr.status === 'paid') throw conflict('ALREADY_PAID', 'This premium is already paid');
    return (await c.query(`INSERT INTO payments(org_id,kind,policy_id,premium_id,amount,idempotency_key,created_by) VALUES ($1,'premium',$2,$3,$4,$5,$6)
      ON CONFLICT (org_id, idempotency_key) DO UPDATE SET status='pending', updated_at=now() WHERE payments.status='failed' RETURNING *`, [a.orgId, pr.policy_id, pr.id, pr.amount, key, a.userId])).rows[0];
  }).catch((e) => { if (e.code === '23505') throw conflict('PAYMENT_IN_PROGRESS', 'A payment for this premium is already in progress'); throw e; });
  if (!pay) throw conflict('PAYMENT_IN_PROGRESS', 'A payment for this premium is already in progress');
  const r = await payWithRetry({ idempotencyKey: key, amount: pay.amount, kind: 'premium', reference: pay.id });
  const done = await tx(async (c) => {
    const row = (await c.query(`UPDATE payments SET status=$2, provider_ref=$3, provider=$4, updated_at=now() WHERE id=$1 RETURNING *`, [pay.id, r.status, r.providerRef, getPayments().kind])).rows[0];
    if (r.status === 'succeeded') await c.query(`UPDATE premiums SET status='paid' WHERE id=$1`, [pay.premium_id]);
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'premium.pay', resourceType: 'policy', resourceId: pay.policy_id, requestId: a.requestId, outcome: r.status === 'succeeded' ? 'success' : 'failure', metadata: { paymentId: pay.id, amount: pay.amount } });
    return row;
  });
  if (r.status !== 'succeeded') throw new AppError(402, 'PAYMENT_DECLINED', 'The payment was declined by the payment sandbox');
  res.status(201).json({ data: done });
}));
