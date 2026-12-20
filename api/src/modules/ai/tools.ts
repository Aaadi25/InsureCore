// Tool registry (MCP-compatible shape: name, description, inputSchema). Only these tools exist; nothing takes a URL, SQL or shell string.
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { onCommit, pool } from '../../db/pool';
import { can, type Permission, type Role } from '../../domain/rbac';
import { audit } from '../../lib/audit';
import { scheduleIndex } from './indexer';

export interface ToolCtx { orgId: string; userId: string; role: Role; requestId?: string; db?: PoolClient }
export interface Tool { name: string; description: string; access: 'read' | 'write'; permission: Permission; schema: z.ZodType<any>; run(ctx: ToolCtx, args: any): Promise<unknown> }
const uuid = z.string().uuid();

export const TOOLS: Tool[] = [
  { name: 'search_claims', description: 'Find claims by claim number, cause or description words (read-only).', access: 'read', permission: 'claim:read',
    schema: z.object({ query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(20).optional() }).strict(),
    async run(c, a) { const q = `%${a.query.replace(/[%_\\]/g, '\\$&')}%`; const r = await (c.db ?? pool).query(`SELECT id,claim_number,status,coverage_code,amount_claimed FROM claims WHERE org_id=$1 AND (claim_number ILIKE $2 OR cause ILIKE $2 OR description ILIKE $2) ORDER BY created_at DESC LIMIT $3`, [c.orgId, q, a.limit ?? 10]); return { claims: r.rows }; } },
  { name: 'get_policy_summary', description: 'Claim counts per status for one policy (read-only).', access: 'read', permission: 'policy:read',
    schema: z.object({ policyId: uuid }).strict(),
    async run(c, a) { const r = await (c.db ?? pool).query(`SELECT status, count(*)::int AS n FROM claims WHERE org_id=$1 AND policy_id=$2 GROUP BY status`, [c.orgId, a.policyId]); return { byStatus: Object.fromEntries(r.rows.map((x) => [x.status, x.n])) }; } },
  { name: 'add_claim_note', description: 'Add an internal note to a claim of the selected policy (WRITE: requires human approval).', access: 'write', permission: 'claim:assess',
    schema: z.object({ policyId: uuid, claimNumber: z.string().regex(/^CLM-[\w-]{3,30}$/), body: z.string().trim().min(1).max(4000) }).strict(),
    async run(c, a) {
      const db = c.db ?? pool;
      const claim = (await db.query('SELECT id FROM claims WHERE org_id=$1 AND policy_id=$2 AND claim_number=$3', [c.orgId, a.policyId, a.claimNumber])).rows[0];
      if (!claim) throw new Error('claim not found on this policy');
      const n = (await db.query('INSERT INTO claim_notes(org_id,claim_id,author_id,body) VALUES ($1,$2,$3,$4) RETURNING id', [c.orgId, claim.id, c.userId, a.body])).rows[0];
      await audit(db, { orgId: c.orgId, actorId: c.userId, action: 'claim.note.ai', resourceType: 'claim', resourceId: claim.id, requestId: c.requestId, metadata: { noteId: n.id } });
      onCommit(db, () => scheduleIndex(c.orgId, 'claim_note', n.id));
      return { noteId: n.id, claimId: claim.id };
    } },
];
export const getTool = (name: string) => TOOLS.find((t) => t.name === name);
export const toolCatalog = () => TOOLS.map((t) => ({ name: t.name, description: t.description, access: t.access, requiredPermission: t.permission, requiresApproval: t.access === 'write', inputSchema: z.toJSONSchema(t.schema) }));
export const mayUse = (role: Role, t: Tool) => can(role, t.permission);
