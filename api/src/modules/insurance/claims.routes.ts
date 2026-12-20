import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool, tx } from '../../db/pool';
import { DOC_ROLES } from '../../domain/access';
import { canTransition } from '../../domain/claimStatus';
import { getStorage } from '../../integrations/storage';
import { audit } from '../../lib/audit';
import { idempotent } from '../../lib/idempotency';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { asyncH, body, query, requirePermission, validate } from '../../middleware/core';
import { appealSchema, assessSchema, assignSchema, claimsService as s, decideSchema, listSchema, loadClaim, submitSchema } from './claims.service';
import { actor, idParam } from './common';

export const claimRoutes = Router({ mergeParams: true });
const cid = (req: any) => idParam(req, 'id', 'Claim');

claimRoutes.post('/claims', requirePermission('claim:submit'), idempotent('claim.submit'), validate(submitSchema), asyncH(async (req, res) => { res.status(201).json({ data: await s.submit(actor(req), body(req)) }); }));
claimRoutes.get('/claims', requirePermission('claim:read'), validate(listSchema, 'query'), asyncH(async (req, res) => { res.json(await s.list(actor(req), query(req))); }));
claimRoutes.get('/claims/:id', requirePermission('claim:read'), asyncH(async (req, res) => { res.json({ data: await s.get(actor(req), cid(req)) }); }));
claimRoutes.get('/claims/:id/timeline', requirePermission('claim:read'), asyncH(async (req, res) => { res.json({ data: await s.timeline(actor(req), cid(req)) }); }));
claimRoutes.post('/claims/:id/assign', requirePermission('claim:assign'), validate(assignSchema), asyncH(async (req, res) => { res.json({ data: await s.assign(actor(req), cid(req), body(req)) }); }));
claimRoutes.post('/claims/:id/assessment', requirePermission('claim:assess'), validate(assessSchema), asyncH(async (req, res) => { res.status(201).json({ data: await s.assess(actor(req), cid(req), body(req)) }); }));
claimRoutes.post('/claims/:id/decision', requirePermission('claim:decide'), idempotent('claim.decide'), validate(decideSchema), asyncH(async (req, res) => { res.json({ data: await s.decide(actor(req), cid(req), body(req)) }); }));
claimRoutes.post('/claims/:id/appeal', requirePermission('claim:appeal'), validate(appealSchema), asyncH(async (req, res) => { res.status(201).json({ data: await s.appeal(actor(req), cid(req), body(req)) }); }));
claimRoutes.post('/claims/:id/settlement', requirePermission('settlement:pay'), idempotent('claim.settle', { required: true }), asyncH(async (req, res) => {
  res.status(201).json({ data: await s.settle(actor(req), cid(req), String(req.header('idempotency-key'))) });
}));

// ---------- evidence documents (secure: server-side authz on every read, private storage, no public URLs) ----------
const MAX = 2 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'application/pdf', 'text/plain'] as const;
const docSchema = z.object({ docType: z.enum(['invoice', 'photo', 'police_report', 'medical_report', 'id_proof', 'other']), filename: z.string().trim().min(1).max(200), contentType: z.enum(TYPES), contentBase64: z.string().min(4).max(Math.ceil(MAX / 3) * 4 + 4) }).strict();
const MAGIC: Record<string, (b: Buffer) => boolean> = { 'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47', 'image/jpeg': (b) => b.subarray(0, 2).toString('hex') === 'ffd8', 'application/pdf': (b) => b.subarray(0, 4).toString() === '%PDF', 'text/plain': (b) => !b.includes(0) };

claimRoutes.post('/claims/:id/documents', requirePermission('document:upload'), validate(docSchema), asyncH(async (req, res) => {
  const a = actor(req); const v = body<z.infer<typeof docSchema>>(req);
  const claim = await loadClaim(a, cid(req));
  if (['settled', 'withdrawn'].includes(claim.status)) throw new AppError(422, 'CLAIM_CLOSED', 'Documents cannot be added to a closed claim');
  const buf = Buffer.from(v.contentBase64, 'base64');
  if (!buf.length || buf.length > MAX) throw new AppError(413, 'FILE_TOO_LARGE', 'Documents must be between 1 byte and 2 MB');
  if (!MAGIC[v.contentType]!(buf)) throw new AppError(422, 'CONTENT_MISMATCH', 'File content does not match the declared type');
  const key = `${a.orgId}/claims/${claim.id}/${randomUUID()}`; // server-generated, never derived from the filename
  await getStorage().put(key, buf, v.contentType);
  const doc = await tx(async (c) => {
    const row = (await c.query(`INSERT INTO claim_documents(org_id,claim_id,uploader_id,doc_type,object_key,filename,content_type,size_bytes,sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      RETURNING id,claim_id,doc_type,filename,content_type,size_bytes,created_at`, [a.orgId, claim.id, a.userId, v.docType, key, v.filename.replace(/[^\w. -]/g, '_'), v.contentType, buf.length, createHash('sha256').update(buf).digest('hex')])).rows[0];
    // an incomplete claim returns to the queue automatically once the missing evidence arrives
    const cur = (await c.query('SELECT * FROM claims WHERE id=$1 FOR UPDATE', [claim.id])).rows[0];
    if (cur.status === 'incomplete' && canTransition('incomplete', 'submitted')) {
      const req2 = (await c.query('SELECT required_docs FROM policy_coverages WHERE policy_id=$1 AND code=$2', [cur.policy_id, cur.coverage_code])).rows[0].required_docs as string[];
      const have = new Set((await c.query('SELECT DISTINCT doc_type FROM claim_documents WHERE claim_id=$1 AND deleted_at IS NULL', [cur.id])).rows.map((r) => r.doc_type));
      if (req2.every((d) => have.has(d))) await c.query(`UPDATE claims SET status='submitted', version=version+1, updated_at=now() WHERE id=$1`, [cur.id]);
    }
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'claim.document.upload', resourceType: 'claim', resourceId: claim.id, requestId: a.requestId, metadata: { documentId: row.id, docType: v.docType, storage: getStorage().kind } });
    return row;
  });
  res.status(201).json({ data: doc });
}));
claimRoutes.get('/documents/:docId/content', asyncH(async (req, res) => {
  const a = actor(req); const id = idParam(req, 'docId', 'Document');
  const d = (await pool.query('SELECT * FROM claim_documents WHERE org_id=$1 AND id=$2 AND deleted_at IS NULL', [a.orgId, id])).rows[0];
  if (!d) throw notFound('Document');
  try { await loadClaim(a, d.claim_id); } catch { d.denied = true; }
  if (d.denied || !DOC_ROLES.includes(a.role)) {
    await audit(pool, { orgId: a.orgId, actorId: a.userId, action: 'claim.document.read', resourceType: 'claim', resourceId: d.claim_id, requestId: a.requestId, outcome: 'denied', metadata: { documentId: id } });
    throw d.denied ? notFound('Document') : forbidden('Your role may not open claim documents');
  }
  const bytes = await getStorage().get(d.object_key);
  if (!bytes) throw new AppError(404, 'DOCUMENT_MISSING', 'The stored file is missing');
  await audit(pool, { orgId: a.orgId, actorId: a.userId, action: 'claim.document.read', resourceType: 'claim', resourceId: d.claim_id, requestId: a.requestId, metadata: { documentId: id } });
  res.setHeader('content-type', d.content_type); res.setHeader('content-disposition', `attachment; filename="${d.filename}"`); res.setHeader('cache-control', 'private, no-store'); res.setHeader('x-content-type-options', 'nosniff');
  res.end(bytes);
}));
claimRoutes.delete('/documents/:docId', requirePermission('document:upload'), asyncH(async (req, res) => {
  const a = actor(req); const id = idParam(req, 'docId', 'Document');
  const d = (await pool.query('SELECT * FROM claim_documents WHERE org_id=$1 AND id=$2 AND deleted_at IS NULL', [a.orgId, id])).rows[0];
  if (!d) throw notFound('Document');
  const claim = await loadClaim(a, d.claim_id);
  if (d.uploader_id !== a.userId) throw forbidden('Only the uploader can remove a document');
  if (!['submitted', 'incomplete'].includes(claim.status)) throw new AppError(422, 'CLAIM_LOCKED', 'Evidence cannot be removed once review has started');
  await tx(async (c) => {   // soft delete: evidence history is kept for audit
    await c.query('UPDATE claim_documents SET deleted_at=now() WHERE id=$1', [id]);
    await audit(c, { orgId: a.orgId, actorId: a.userId, action: 'claim.document.delete', resourceType: 'claim', resourceId: claim.id, requestId: a.requestId, metadata: { documentId: id } });
  });
  res.status(204).end();
}));
