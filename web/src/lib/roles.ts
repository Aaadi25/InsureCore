export type Role = 'admin' | 'agent' | 'underwriter' | 'claims_officer' | 'finance_officer' | 'policyholder';
export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrator', agent: 'Insurance agent', underwriter: 'Underwriter', claims_officer: 'Claims officer', finance_officer: 'Finance officer', policyholder: 'Policyholder' };
const ALL: Role[] = ['admin', 'agent', 'underwriter', 'claims_officer', 'finance_officer', 'policyholder'];
const STAFF: Role[] = ['admin', 'agent', 'underwriter', 'claims_officer', 'finance_officer'];

export type Icon = 'dashboard' | 'quotes' | 'policies' | 'claims' | 'reports' | 'assistant' | 'team' | 'invitations' | 'audit' | 'notifications';
export interface NavItem { href: string; label: string; roles: Role[]; icon: Icon }
// Navigation differs per role. This is UX only: the Express API enforces every permission server-side.
export const ORG_NAV: NavItem[] = [
  { href: '', label: 'Dashboard', roles: ALL, icon: 'dashboard' },
  { href: '/quotes', label: 'Quotes', roles: ['admin', 'agent', 'underwriter', 'policyholder'], icon: 'quotes' },
  { href: '/policies', label: 'Policies', roles: ALL, icon: 'policies' },
  { href: '/claims', label: 'Claims', roles: ALL, icon: 'claims' },
  { href: '/reports', label: 'Reports', roles: ['admin', 'underwriter', 'finance_officer'], icon: 'reports' },
  { href: '/assistant', label: 'AI assistant', roles: STAFF, icon: 'assistant' },
  { href: '/notifications', label: 'Notifications', roles: ALL, icon: 'notifications' },
  { href: '/team', label: 'Team', roles: STAFF, icon: 'team' },
  { href: '/invitations', label: 'Invitations', roles: ['admin'], icon: 'invitations' },
  { href: '/audit', label: 'Audit trail', roles: ['admin'], icon: 'audit' },
];
export const navFor = (role: Role) => ORG_NAV.filter((n) => n.roles.includes(role));

type Action = 'quote:create' | 'quote:underwrite' | 'policy:issue' | 'policy:renew' | 'endorse:request' | 'endorse:approve' | 'claim:submit' | 'claim:assign' | 'claim:assess' | 'claim:decide' | 'claim:appeal' | 'claim:settle' | 'doc:upload' | 'premium:pay' | 'invite' | 'audit' | 'ai:agent' | 'team:write';
const PERMS: Record<Role, Action[]> = {
  admin: ['claim:assign', 'invite', 'audit', 'team:write'],
  agent: ['quote:create', 'policy:issue', 'policy:renew', 'endorse:request', 'claim:submit', 'doc:upload', 'premium:pay'],
  underwriter: ['quote:underwrite', 'policy:issue', 'policy:renew', 'endorse:approve'],
  claims_officer: ['claim:assign', 'claim:assess', 'claim:decide', 'doc:upload', 'ai:agent'],
  finance_officer: ['claim:settle', 'premium:pay'],
  policyholder: ['quote:create', 'policy:issue', 'endorse:request', 'claim:submit', 'claim:appeal', 'doc:upload', 'premium:pay'],
};
export const can = (role: Role, a: Action) => PERMS[role].includes(a);

// Mirrors the server-side claim state machine (api/src/domain/claimStatus.ts)
export const CLAIM_STATUSES = ['submitted', 'incomplete', 'under_review', 'approved', 'rejected', 'appealed', 'settled', 'withdrawn'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
export const label = (s: string) => s.replace(/_/g, ' ');
/** Which claim actions the UI offers for a role + status (the API re-checks everything). */
export function claimActions(role: Role, status: ClaimStatus): ('assign' | 'assess' | 'decide' | 'appeal' | 'settle' | 'upload')[] {
  const out: ('assign' | 'assess' | 'decide' | 'appeal' | 'settle' | 'upload')[] = [];
  if (can(role, 'claim:assign') && status === 'submitted') out.push('assign');
  if (can(role, 'claim:assess') && (status === 'under_review' || status === 'appealed')) out.push('assess');
  if (can(role, 'claim:decide') && (status === 'under_review' || status === 'appealed')) out.push('decide');
  if (can(role, 'claim:appeal') && status === 'rejected') out.push('appeal');
  if (can(role, 'claim:settle') && status === 'approved') out.push('settle');
  if (can(role, 'doc:upload') && ['submitted', 'incomplete', 'under_review'].includes(status)) out.push('upload');
  return out;
}
