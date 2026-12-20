// InsureCore roles. Role-level checks live here; record-level checks (own policy / own claim / own book) live in src/domain/access.ts.
export type Role = 'admin' | 'agent' | 'underwriter' | 'claims_officer' | 'finance_officer' | 'policyholder';
export const ROLES: Role[] = ['admin', 'agent', 'underwriter', 'claims_officer', 'finance_officer', 'policyholder'];
export type Permission =
  | 'org:read' | 'product:read' | 'product:write'
  | 'quote:create' | 'quote:read' | 'quote:underwrite'
  | 'policy:read' | 'policy:issue' | 'policy:renew' | 'endorsement:request' | 'endorsement:approve' | 'insured:read_sensitive'
  | 'claim:submit' | 'claim:read' | 'claim:assign' | 'claim:assess' | 'claim:decide' | 'claim:appeal'
  | 'document:upload' | 'settlement:pay' | 'premium:pay' | 'report:read' | 'audit:read' | 'member:manage' | 'team:write' | 'ai:use' | 'ai:admin';
const STAFF: Permission[] = ['org:read', 'product:read', 'quote:read', 'policy:read', 'claim:read', 'ai:use'];
export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set<Permission>([...STAFF, 'product:write', 'report:read', 'audit:read', 'member:manage', 'team:write', 'insured:read_sensitive', 'claim:assign', 'ai:admin']),
  agent: new Set<Permission>([...STAFF, 'quote:create', 'policy:issue', 'policy:renew', 'endorsement:request', 'claim:submit', 'document:upload', 'premium:pay']),
  underwriter: new Set<Permission>([...STAFF, 'product:write', 'quote:underwrite', 'policy:issue', 'policy:renew', 'endorsement:approve', 'insured:read_sensitive', 'report:read']),
  claims_officer: new Set<Permission>([...STAFF, 'claim:assign', 'claim:assess', 'claim:decide', 'document:upload']),
  finance_officer: new Set<Permission>([...STAFF, 'settlement:pay', 'premium:pay', 'report:read']),
  // policyholders read only their OWN records (enforced in access.ts); no AI, no reports
  policyholder: new Set<Permission>(['product:read', 'quote:create', 'quote:read', 'policy:read', 'endorsement:request', 'claim:submit', 'claim:read', 'claim:appeal', 'document:upload', 'premium:pay']),
};
export const can = (role: Role, p: Permission) => ROLE_PERMISSIONS[role].has(p);
