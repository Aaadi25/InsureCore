import { createHash } from 'node:crypto';
import { config } from '../../config';
import { pool } from '../../db/pool';
import { logger } from '../../lib/logger';
import { cosine, getProvider } from './provider';
import { chunkText, redact } from './text';

export type SourceType = 'policy' | 'claim' | 'claim_note';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// Only non-sensitive business facts are indexed (no national IDs, DOBs, emails or document contents). Scope 'staff' = any staff role.
async function loadSource(orgId: string, type: SourceType, id: string) {
  if (type === 'policy') {
    const p = (await pool.query(`SELECT p.id,p.policy_number,p.status,p.effective_from,p.effective_to,p.sum_insured,pr.name product,string_agg(c.code || ' (limit ' || c.limit_amount || ', deductible ' || c.deductible || coalesce(', excludes ' || nullif(array_to_string(c.exclusions, '/'), ''), '') || ')', '; ') cov
      FROM policies p JOIN products pr ON pr.id=p.product_id LEFT JOIN policy_coverages c ON c.policy_id=p.id WHERE p.org_id=$1 AND p.id=$2 GROUP BY p.id, pr.name`, [orgId, id])).rows[0];
    return p && { claimId: null, policyId: p.id, scope: 'staff', text: `Policy ${p.policy_number} (${p.product}, status ${p.status}) covers ${p.effective_from} to ${p.effective_to}, sum insured ${p.sum_insured}. Coverages: ${p.cov ?? 'none'}.` };
  }
  if (type === 'claim') {
    const c = (await pool.query(`SELECT c.id,c.policy_id,c.claim_number,c.status,c.coverage_code,c.cause,c.incident_date,c.amount_claimed,c.approved_amount,c.description,p.policy_number FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1 AND c.id=$2`, [orgId, id])).rows[0];
    return c && { claimId: c.id, policyId: c.policy_id, scope: 'staff', text: `${c.description ? `${c.description} ` : ''}(Claim ${c.claim_number}, policy ${c.policy_number}, ${c.coverage_code}, cause ${c.cause}, incident ${c.incident_date}, claimed ${c.amount_claimed}, status ${c.status}${c.approved_amount ? `, approved ${c.approved_amount}` : ''})` };
  }
  const n = (await pool.query('SELECT n.claim_id, c.policy_id, c.claim_number, n.body FROM claim_notes n JOIN claims c ON c.id=n.claim_id WHERE n.org_id=$1 AND n.id=$2', [orgId, id])).rows[0];
  return n && { claimId: n.claim_id, policyId: n.policy_id, scope: 'staff', text: `Note on claim ${n.claim_number}: ${n.body}` };
}

/** (Re)index one source. Unchanged chunks are skipped (content hash); removed/disabled sources are tombstoned. Idempotent. */
export async function indexSource(orgId: string, type: SourceType, id: string): Promise<number> {
  const provider = getProvider(); const ver = provider.embedVersion;
  const src = await loadSource(orgId, type, id);
  if (!src) { await pool.query('UPDATE ai_chunks SET deleted_at=now() WHERE org_id=$1 AND source_type=$2 AND source_id=$3 AND deleted_at IS NULL', [orgId, type, id]); return 0; }
  const chunks = chunkText(redact(src.text));
  const existing = new Map((await pool.query('SELECT chunk_index, content_hash, embedding_version, deleted_at FROM ai_chunks WHERE org_id=$1 AND source_type=$2 AND source_id=$3', [orgId, type, id])).rows.map((r) => [r.chunk_index, r]));
  const todo = chunks.map((content, i) => ({ content, i, h: sha(content) })).filter(({ i, h }) => { const e = existing.get(i); return !e || e.content_hash !== h || e.embedding_version !== ver || e.deleted_at; });
  if (todo.length) {
    const vecs = await provider.embed(todo.map((t) => t.content));
    for (const [k, t] of todo.entries()) {
      await pool.query(`INSERT INTO ai_chunks(org_id,source_type,source_id,claim_id,policy_id,chunk_index,content,content_hash,embedding,embedding_version,access_scope,deleted_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::real[],$10,$11,NULL,now())
        ON CONFLICT (org_id,source_type,source_id,chunk_index) DO UPDATE SET content=$7,content_hash=$8,embedding=$9::real[],embedding_version=$10,access_scope=$11,claim_id=$4,policy_id=$5,deleted_at=NULL,updated_at=now()`,
        [orgId, type, id, src.claimId, src.policyId, t.i, t.content, t.h, vecs[k], ver, src.scope]);
    }
  }
  await pool.query('UPDATE ai_chunks SET deleted_at=now() WHERE org_id=$1 AND source_type=$2 AND source_id=$3 AND chunk_index >= $4 AND deleted_at IS NULL', [orgId, type, id, chunks.length]);
  return todo.length;
}

/** Fire-and-forget after a business transaction commits. AI problems must never fail or slow the core workflow. */
const pending = new Set<string>();
export function scheduleIndex(orgId: string, type: SourceType, id: string) {
  if (!config.AI_ENABLED) return;
  const key = `${orgId}:${type}:${id}`; if (pending.has(key)) return; pending.add(key);
  setTimeout(() => { pending.delete(key); indexSource(orgId, type, id).catch((e) => logger.warn({ err: e?.message, orgId, type }, 'ai index skipped')); }, 50).unref();
}

export async function reindexOrg(orgId: string) {
  let n = 0;
  for (const [type, sql] of [['policy', 'SELECT id FROM policies WHERE org_id=$1'], ['claim', 'SELECT id FROM claims WHERE org_id=$1'], ['claim_note', 'SELECT id FROM claim_notes WHERE org_id=$1']] as const)
    for (const r of (await pool.query(sql, [orgId])).rows) n += await indexSource(orgId, type, r.id);
  return { embeddedChunks: n };
}

export interface Hit { n: number; sourceType: SourceType; sourceId: string; claimId: string | null; policyId: string | null; content: string; score: number }
/** Tenant, role, lifecycle and source-existence filters run in SQL BEFORE any similarity is computed, so out-of-scope records can never rank. */
export async function retrieve(orgId: string, role: string, query: string, opts: { policyId?: string; k?: number; minScore?: number } = {}): Promise<Hit[]> {
  const provider = getProvider();
  const [qv] = await provider.embed([redact(query)]);
  const scopes = role === 'policyholder' ? [] : ['org', 'staff']; // policyholders get nothing from the org-wide index
  const params: unknown[] = [orgId, scopes, provider.embedVersion]; if (opts.policyId) params.push(opts.policyId);
  const rows = (await pool.query(`SELECT c.source_type, c.source_id, c.claim_id, c.policy_id, c.content, c.embedding FROM ai_chunks c
    WHERE c.org_id=$1 AND c.deleted_at IS NULL AND (c.retention_until IS NULL OR c.retention_until > now()) AND c.access_scope = ANY($2) AND c.embedding_version=$3
      ${opts.policyId ? 'AND c.policy_id=$4' : ''}
      AND CASE c.source_type
        WHEN 'policy' THEN EXISTS (SELECT 1 FROM policies p WHERE p.org_id=c.org_id AND p.id=c.source_id)
        WHEN 'claim' THEN EXISTS (SELECT 1 FROM claims x WHERE x.org_id=c.org_id AND x.id=c.source_id AND x.status <> 'withdrawn')
        WHEN 'claim_note' THEN EXISTS (SELECT 1 FROM claim_notes n WHERE n.org_id=c.org_id AND n.id=c.source_id)
        ELSE false END
    ORDER BY c.updated_at DESC LIMIT 3000`, params)).rows;
  return rows.map((r) => ({ sourceType: r.source_type, sourceId: r.source_id, claimId: r.claim_id, policyId: r.policy_id, content: r.content, score: cosine(qv!, r.embedding as number[]) }))
    .filter((h) => h.score >= (opts.minScore ?? 0.2)).sort((a, b) => b.score - a.score).slice(0, opts.k ?? 5).map((h, i) => ({ ...h, n: i + 1 }));
}
