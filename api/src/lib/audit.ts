import type { Db } from '../db/pool';
/** Append-only audit trail (audit_logs has an UPDATE/DELETE-forbidding trigger). Call inside the business transaction. */
export async function audit(db: Db, e: { orgId: string; actorId: string | null; action: string; resourceType: string; resourceId: string; requestId?: string; outcome?: 'success' | 'denied' | 'failure'; metadata?: object }) {
  await db.query(`INSERT INTO audit_logs(org_id,actor_id,action,resource_type,resource_id,outcome,request_id,metadata) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [e.orgId, e.actorId, e.action, e.resourceType, e.resourceId, e.outcome ?? 'success', e.requestId ?? null, JSON.stringify(e.metadata ?? {})]);
}
