import { Router } from 'express';
import { pool } from '../../db/pool';
import { claimScope, policyScope } from '../../domain/access';
import { asyncH, requirePermission } from '../../middleware/core';
import { actor } from '../insurance/common';
import { callAnalytics } from './analytics.client';

const MAX = 10_000;
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : null);
export const analyticsRoutes = Router({ mergeParams: true });

// Dashboard numbers for ANY role, scoped by the same record-level rules as the lists (a policyholder sees only their own).
analyticsRoutes.get('/dashboard', asyncH(async (req, res) => {
  const a = actor(req);
  const pp: unknown[] = [a.orgId]; const ps = policyScope(a.role, a.userId, pp);
  const cp: unknown[] = [a.orgId]; const cs = claimScope(a.role, a.userId, cp);
  const [pol, cl, months, recent] = await Promise.all([
    pool.query(`SELECT count(*) FILTER (WHERE p.status='active' AND p.effective_to > current_date)::int active, COALESCE(sum(p.premium) FILTER (WHERE p.status='active'),0)::text gwp FROM policies p WHERE p.org_id=$1${ps}`, pp),
    pool.query(`SELECT c.status, count(*)::int n, COALESCE(sum(c.approved_amount),0)::text approved FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1${cs} GROUP BY c.status`, cp),
    pool.query(`SELECT to_char(date_trunc('month', c.created_at),'YYYY-MM') m, count(*)::int n FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1${cs} AND c.created_at > now() - interval '6 months' GROUP BY 1 ORDER BY 1`, cp),
    pool.query(`SELECT c.id, c.claim_number, c.status, c.amount_claimed, c.created_at, p.policy_number FROM claims c JOIN policies p ON p.id=c.policy_id WHERE c.org_id=$1${cs} ORDER BY c.created_at DESC LIMIT 6`, cp),
  ]);
  const byStatus = Object.fromEntries(cl.rows.map((r) => [r.status, r.n]));
  const open = ['submitted', 'incomplete', 'under_review', 'appealed'].reduce((s, k) => s + (byStatus[k] ?? 0), 0);
  const settledAmt = cl.rows.find((r) => r.status === 'settled')?.approved ?? '0';
  res.json({ data: { activePolicies: pol.rows[0].active, grossWrittenPremium: pol.rows[0].gwp, openClaims: open, settledAmount: settledAmt, claimsByStatus: byStatus, claimsPerMonth: months.rows, recentClaims: recent.rows } });
}));

// Claims analytics from the Python service (volumes, processing time, anomaly indicators, risk). Advisory only: it never decides.
analyticsRoutes.get('/claims-analytics', requirePermission('report:read'), asyncH(async (req, res) => {
  const rows = (await pool.query(`SELECT c.id, c.policy_id, pr.line, c.coverage_code, c.status, c.amount_claimed::text, c.approved_amount::text, c.incident_date, c.created_at, c.decided_at, c.settled_at, p.effective_from
    FROM claims c JOIN policies p ON p.id=c.policy_id JOIN products pr ON pr.id=p.product_id WHERE c.org_id=$1 ORDER BY c.created_at LIMIT ${MAX + 1}`, [req.member!.orgId])).rows;
  const truncated = rows.length > MAX; rows.length = Math.min(rows.length, MAX);
  // no names, emails or documents leave the API: only pseudonymous ids and numbers
  const claims = rows.map((r) => ({ claim_id: r.id, policy_id: r.policy_id, line: r.line, coverage: r.coverage_code, status: r.status, amount_claimed: r.amount_claimed, approved_amount: r.approved_amount, incident_date: r.incident_date, policy_start: r.effective_from, created_at: iso(r.created_at), decided_at: iso(r.decided_at), settled_at: iso(r.settled_at) }));
  const data = await callAnalytics('/v1/analytics/claims', { claims }, req.id);
  res.json({ data, meta: { claimsAnalyzed: claims.length, truncated, advisory: true } });
}));
