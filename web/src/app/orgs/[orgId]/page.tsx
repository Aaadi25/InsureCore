'use client';
import { useQuery } from '@tanstack/react-query';
import { Banknote, FileText, ShieldCheck, Siren } from 'lucide-react';
import Link from 'next/link';
import { useOrg } from '@/components/OrgContext';
import { BarChart, Card, Empty, ErrorState, Loading, money, PageHeader, StatCard, StatusBadge, Table, Td } from '@/components/States';
import { api } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/roles';
import type { Dashboard } from '@/lib/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(2, 4)}`;

export default function DashboardPage() {
  const { orgId, orgName, role } = useOrg();
  const q = useQuery({ queryKey: ['dashboard', orgId], queryFn: () => api<{ data: Dashboard }>(`orgs/${orgId}/dashboard`).then((r) => r.data) });
  return (
    <div className="space-y-6">
      <PageHeader title="Dashboard" subtitle={`${orgName} · signed in as ${ROLE_LABEL[role]}${role === 'policyholder' ? ' (you only see your own policies and claims)' : ''}`} />
      {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard title="Active policies" value={q.data!.activePolicies} icon={<ShieldCheck className="h-5 w-5" />} gradient="bg-gradient-to-br from-indigo-500 to-indigo-700" />
            <StatCard title="Written premium" value={money(q.data!.grossWrittenPremium)} icon={<Banknote className="h-5 w-5" />} gradient="bg-gradient-to-br from-teal-500 to-emerald-600" />
            <StatCard title="Open claims" value={q.data!.openClaims} icon={<Siren className="h-5 w-5" />} gradient="bg-gradient-to-br from-amber-500 to-orange-600" hint="submitted, incomplete, in review, appealed" />
            <StatCard title="Settled amount" value={money(q.data!.settledAmount)} icon={<FileText className="h-5 w-5" />} gradient="bg-gradient-to-br from-violet-500 to-fuchsia-600" />
          </div>
          <div className="grid gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3"><Card title="Claims per month (last 6 months)"><BarChart title="Claims per month" data={q.data!.claimsPerMonth.map((x) => ({ label: monthLabel(x.m), value: x.n }))} /></Card></div>
            <div className="lg:col-span-2"><Card title="Claims by status">
              {Object.keys(q.data!.claimsByStatus).length === 0 ? <Empty title="No claims yet" /> :
                <ul className="space-y-2">{Object.entries(q.data!.claimsByStatus).map(([s, n]) => <li key={s} className="flex items-center justify-between"><StatusBadge status={s} /><span className="text-sm font-semibold text-slate-700">{n}</span></li>)}</ul>}
            </Card></div>
          </div>
          <Card title="Recent claims" action={<Link href={`/orgs/${orgId}/claims`} className="text-sm font-medium text-brand-700 hover:underline">View all</Link>}>
            {q.data!.recentClaims.length === 0 ? <Empty title="No claims yet" /> : (
              <Table head={['Claim', 'Policy', 'Amount', 'Status', 'Filed']} caption="Recent claims">
                {q.data!.recentClaims.map((c) => (
                  <tr key={c.id}><Td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/claims/${c.id}`}>{c.claim_number}</Link></Td><Td>{c.policy_number}</Td><Td>{money(c.amount_claimed)}</Td><Td><StatusBadge status={c.status} /></Td><Td>{new Date(c.created_at).toLocaleDateString()}</Td></tr>
                ))}
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
