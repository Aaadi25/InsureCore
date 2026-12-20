'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock, Layers, Timer } from 'lucide-react';
import Link from 'next/link';
import { useOrg } from '@/components/OrgContext';
import { Badge, BarChart, Card, Empty, ErrorState, Forbidden, Loading, money, PageHeader, StatCard, Table, Td } from '@/components/States';
import { api } from '@/lib/api';
import { label } from '@/lib/roles';

interface Analytics {
  advisory: string;
  volumes: { total: number; by_month: Record<string, number>; by_status: Record<string, number>; by_line: Record<string, number> };
  processing: { decided_count: number; median_days_to_decision: number | null; p90_days_to_decision: number | null; median_days_decision_to_settlement: number | null; open_claims: number };
  anomalies: { claim_id: string; indicators: string[]; score: number }[]; anomaly_count: number;
  risk_by_line: { line: string; claims: number; total_claimed: string; total_approved: string; approval_rate: number | null; avg_severity: string | null }[];
}
const days = (n: number | null) => (n == null ? '—' : `${n} d`);

export default function ReportsPage() {
  const { orgId, role } = useOrg(); const allowed = ['admin', 'underwriter', 'finance_officer'].includes(role);
  const q = useQuery({ queryKey: ['claims-analytics', orgId], enabled: allowed, queryFn: () => api<{ data: Analytics; meta: { claimsAnalyzed: number; truncated: boolean } }>(`orgs/${orgId}/claims-analytics`) });
  if (!allowed) return <Forbidden what="reports" />;
  return (
    <div className="space-y-6">
      <PageHeader title="Claims analytics" subtitle="Computed by the Python (FastAPI) analytics service from pseudonymous claim data. Advisory only." />
      {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (() => {
        const a = q.data!.data;
        return <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard title="Claims analysed" value={a.volumes.total} icon={<Layers className="h-5 w-5" />} gradient="bg-gradient-to-br from-indigo-500 to-indigo-700" />
            <StatCard title="Median days to decision" value={days(a.processing.median_days_to_decision)} icon={<Clock className="h-5 w-5" />} gradient="bg-gradient-to-br from-teal-500 to-emerald-600" hint={`p90 ${days(a.processing.p90_days_to_decision)}`} />
            <StatCard title="Decision to payment" value={days(a.processing.median_days_decision_to_settlement)} icon={<Timer className="h-5 w-5" />} gradient="bg-gradient-to-br from-sky-500 to-blue-600" />
            <StatCard title="Anomaly flags" value={a.anomaly_count} icon={<AlertTriangle className="h-5 w-5" />} gradient="bg-gradient-to-br from-amber-500 to-orange-600" hint="for human review" />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Claims per month"><BarChart title="Claims per month" data={Object.entries(a.volumes.by_month).map(([m, n]) => ({ label: m.slice(2), value: n }))} /></Card>
            <Card title="Claims by status"><BarChart title="Claims by status" data={Object.entries(a.volumes.by_status).map(([s, n]) => ({ label: label(s), value: n }))} /></Card>
          </div>
          <Card title="Risk by product line">
            <Table head={['Line', 'Claims', 'Claimed', 'Approved', 'Approval rate', 'Avg severity']} caption="Risk by line">
              {a.risk_by_line.map((r) => <tr key={r.line}><Td className="capitalize">{r.line}</Td><Td>{r.claims}</Td><Td>{money(r.total_claimed)}</Td><Td>{money(r.total_approved)}</Td><Td>{r.approval_rate == null ? '—' : `${Math.round(r.approval_rate * 100)}%`}</Td><Td>{money(r.avg_severity)}</Td></tr>)}
            </Table>
          </Card>
          <Card title="Anomaly indicators">
            {a.anomalies.length === 0 ? <Empty title="No anomalies flagged" /> : (
              <Table head={['Claim', 'Score', 'Indicators']} caption="Anomalies">
                {a.anomalies.map((x) => <tr key={x.claim_id}><Td><Link className="text-brand-700 hover:underline" href={`/orgs/${orgId}/claims/${x.claim_id}`}>Open claim</Link></Td><Td>{x.score}</Td><Td className="whitespace-normal">{x.indicators.map((i) => <Badge key={i} tone="amber">{label(i)}</Badge>)}</Td></tr>)}
              </Table>
            )}
          </Card>
          <p className="text-xs text-slate-500">{a.advisory} {q.data!.meta.truncated && 'Only the first 10,000 claims were analysed.'}</p>
        </>;
      })()}
    </div>
  );
}
