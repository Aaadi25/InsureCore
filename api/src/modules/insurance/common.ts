import type { Request } from 'express';
import { z } from 'zod';
import type { Role } from '../../domain/rbac';
import { notFound } from '../../lib/errors';

export const uuid = z.string().uuid();
export const money = z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'amount must be a positive decimal with at most 2 places'));
export const isoDate = z.string().date();
export const pageSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export type Actor = { orgId: string; userId: string; role: Role; requestId: string };
export const actor = (req: Request): Actor => ({ orgId: req.member!.orgId, userId: req.auth!.userId, role: req.member!.role, requestId: req.id });
export const idParam = (req: Request, name: string, what: string) => { const r = uuid.safeParse(req.params[name]); if (!r.success) throw notFound(what); return r.data; };
export const today = () => new Date().toISOString().slice(0, 10);
export const addMonths = (d: string, m: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + m); return x.toISOString().slice(0, 10); };
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const ref = (prefix: string) => `${prefix}-${new Date().getUTCFullYear()}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
export const ageOn = (dob: string, on: string) => { const [y, m, d] = dob.split('-').map(Number); const [Y, M, D] = on.split('-').map(Number); return Y! - y! - (M! < m! || (M === m && D! < d!) ? 1 : 0); };
