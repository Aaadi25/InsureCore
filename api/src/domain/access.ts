// Record-level access rules (server-side). Returned SQL fragments are appended to queries that are ALREADY tenant-scoped.
import type { Role } from './rbac';
/** Who may see a policy row (alias p). Policyholders: own policies. Agents: their own book. Other staff: whole org. */
export function policyScope(role: Role, userId: string, params: unknown[], alias = 'p') {
  if (role === 'policyholder') { params.push(userId); return ` AND ${alias}.holder_user_id = $${params.length}`; }
  if (role === 'agent') { params.push(userId); return ` AND ${alias}.agent_id = $${params.length}`; }
  return '';
}
/** Who may see a claim (alias c, joined policy alias p). Policyholders: own claims. Agents: claims on their book. */
export function claimScope(role: Role, userId: string, params: unknown[]) {
  if (role === 'policyholder') { params.push(userId); return ` AND (c.claimant_user_id = $${params.length} OR p.holder_user_id = $${params.length})`; }
  if (role === 'agent') { params.push(userId); return ` AND p.agent_id = $${params.length}`; }
  return '';
}
/** Quotes: policyholders see quotes for their own insured record; agents see their own; other staff all. */
export function quoteScope(role: Role, userId: string, params: unknown[]) {
  if (role === 'policyholder') { params.push(userId); return ` AND i.user_id = $${params.length}`; }
  if (role === 'agent') { params.push(userId); return ` AND q.created_by = $${params.length}`; }
  return '';
}
/** Claim documents are more sensitive than the claim itself: agents and underwriters do NOT get document access. */
export const DOC_ROLES: Role[] = ['admin', 'claims_officer', 'finance_officer', 'policyholder'];
export const maskNationalId = (last4: string) => `XXX-XX-${last4}`;
