// Products, coverages and insured parties (incl. mock KYC). Sensitive fields: national ID stored as HMAC + last 4 only.
import { createHmac } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config';
import { pool, tx } from '../../db/pool';
import { can } from '../../domain/rbac';
import { maskNationalId } from '../../domain/access';
import { getIdentity } from '../../integrations/identity';
import { audit } from '../../lib/audit';
import { AppError, conflict, notFound } from '../../lib/errors';
import { asyncH, body, query, requirePermission, validate } from '../../middleware/core';
import { actor, idParam, isoDate, money, pageSchema, uuid, type Actor } from './common';

const code = z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/);
const cause = z.string().regex(/^[a-z_]{2,40}$/);
const DOCS = ['invoice', 'photo', 'police_report', 'medical_report', 'id_proof', 'other'] as const;
export const productSchema = z.object({
  code, name: z.string().trim().min(1).max(120), line: z.enum(['motor', 'home', 'health', 'travel']), ruleVersion: z.enum(['v1', 'v2']).default('v1'),
  coverages: z.array(z.object({ code, name: z.string().trim().min(1).max(120), limitRatio: z.number().gt(0).max(1), deductible: money, exclusions: z.array(cause).max(20).default([]), requiredDocs: z.array(z.enum(DOCS)).min(1).max(6).default(['invoice']) })).min(1).max(10),
}).strict();
export const insuredSchema = z.object({
  fullName: z.string().trim().min(1).max(160), email: z.string().trim().toLowerCase().email().max(254), dateOfBirth: isoDate,
  nationalId: z.string().regex(/^\d{9,12}$/, 'nationalId must be 9-12 digits (synthetic only)'), userId: uuid.optional(),
}).strict();

export const catalogRoutes = Router({ mergeParams: true });

catalogRoutes.get('/products', requirePermission('product:read'), asyncH(async (req, res) => {
  const rows = (await pool.query(`SELECT p.*, COALESCE(json_agg(c ORDER BY c.code) FILTER (WHERE c.id IS NOT NULL), '[]') AS coverages
    FROM products p LEFT JOIN coverages c ON c.product_id=p.id WHERE p.org_id=$1 AND p.active GROUP BY p.id ORDER BY p.code`, [req.member!.orgId])).rows;
  res.json({ data: rows });
}));
catalogRoutes.post('/products', requirePermission('product:write'), validate(productSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof productSchema>>(req);
  const p = await tx(async (c) => {
    let prod;
    try { prod = (await c.query('INSERT INTO products(org_id,code,name,line,rule_version) VALUES ($1,$2,$3,$4,$5) RETURNING *', [a.orgId, v.code, v.name, v.line, v.ruleVersion])).rows[0]; }
    catch (e: any) { if (e.code === '23505') throw conflict('PRODUCT_EXISTS', 'A product with this code already exists'); throw e; }
    for (const cv of v.coverages) await c.query('INSERT INTO coverages(org_id,product_id,code,name,limit_ratio,deductible,exclusions,required_docs) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [a.orgId, prod.id, cv.code, cv.name, cv.limitRatio, cv.deductible, cv.exclusions, cv.requiredDocs]);
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'product.create', resourceType: 'product', resourceId: prod.id, requestId: a.requestId, metadata: { code: v.code, ruleVersion: v.ruleVersion } });
    return prod;
  });
  res.status(201).json({ data: p });
}));

/** Masking: national ID is never returned in full (not even stored). DOB is shown only to underwriters/admins or the person themselves. */
export function presentInsured(i: any, a: Actor) {
  const full = can(a.role, 'insured:read_sensitive') || i.user_id === a.userId;
  return { id: i.id, fullName: i.full_name, email: i.email, userId: i.user_id, nationalId: maskNationalId(i.national_id_last4), dateOfBirth: full ? i.date_of_birth : `${String(i.date_of_birth).slice(0, 4)}-**-**`, kycStatus: i.kyc_status, createdAt: i.created_at };
}
const insuredScope = (a: Actor, p: unknown[]) => (a.role === 'policyholder' ? (p.push(a.userId), ` AND user_id=$${p.length}`) : a.role === 'agent' ? (p.push(a.userId), ` AND (created_by=$${p.length})`) : '');
export async function loadInsured(a: Actor, id: string, db = pool as any) {
  const p: unknown[] = [a.orgId, id]; const r = (await db.query(`SELECT * FROM insured_parties WHERE org_id=$1 AND id=$2${insuredScope(a, p)}`, p)).rows[0];
  if (!r) throw notFound('Insured party'); return r;
}

catalogRoutes.post('/insured', requirePermission('quote:create'), validate(insuredSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof insuredSchema>>(req);
  const userId = a.role === 'policyholder' ? a.userId : v.userId ?? null; // policyholders can only register themselves
  const hash = createHmac('sha256', config.JWT_ACCESS_SECRET).update(`${a.orgId}:${v.nationalId}`).digest('hex');
  try {
    const r = await tx(async (c) => {
      const row = (await c.query(`INSERT INTO insured_parties(org_id,user_id,full_name,email,date_of_birth,national_id_hash,national_id_last4,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [a.orgId, userId, v.fullName, v.email, v.dateOfBirth, hash, v.nationalId.slice(-4), a.userId])).rows[0];
      await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'insured.create', resourceType: 'insured', resourceId: row.id, requestId: a.requestId });
      return row;
    });
    res.status(201).json({ data: presentInsured(r, a) });
  } catch (e: any) {
    if (e.code === '23505') throw conflict('INSURED_EXISTS', 'This person is already registered');
    if (e.code === '23503') throw new AppError(422, 'INVALID_REFERENCE', 'userId is not a member of this organization');
    throw e;
  }
}));
catalogRoutes.get('/insured', requirePermission('quote:read'), validate(pageSchema, 'query'), asyncH(async (req, res) => {
  const a = actor(req); const q = query<z.infer<typeof pageSchema>>(req); const p: unknown[] = [a.orgId]; const w = `org_id=$1${insuredScope(a, p)}`;
  const rows = (await pool.query(`SELECT * FROM insured_parties WHERE ${w} ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, p)).rows;
  const total = (await pool.query(`SELECT count(*)::int n FROM insured_parties WHERE ${w}`, p)).rows[0].n;
  res.json({ data: rows.map((r) => presentInsured(r, a)), meta: { page: q.page, limit: q.limit, total } });
}));
catalogRoutes.post('/insured/:id/verify', requirePermission('quote:create'), asyncH(async (req, res) => {
  const a = actor(req); const i = await loadInsured(a, idParam(req, 'id', 'Insured party'));
  if (i.kyc_status === 'verified') { res.json({ data: presentInsured(i, a) }); return; }            // idempotent
  const r = await getIdentity().verify({ fullName: i.full_name, dateOfBirth: i.date_of_birth, nationalIdLast4: i.national_id_last4 });
  const row = await tx(async (c) => {
    const u = (await c.query('UPDATE insured_parties SET kyc_status=$3, kyc_ref=$4 WHERE org_id=$1 AND id=$2 RETURNING *', [a.orgId, i.id, r.status, r.ref])).rows[0];
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'insured.kyc', resourceType: 'insured', resourceId: i.id, requestId: a.requestId, outcome: r.status === 'verified' ? 'success' : 'failure', metadata: { provider: getIdentity().kind } });
    return u;
  });
  res.json({ data: presentInsured(row, a) });
}));
