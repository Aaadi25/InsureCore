'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, money, PageHeader, StatusBadge, Table, Td } from '@/components/States';
import { api } from '@/lib/api';
import type { Page, Policy } from '@/lib/types';

const FILTERS = ['', 'active', 'expired', 'cancelled'];

export default function PoliciesPage() {
  const { orgId, role } = useOrg(); const [status, setStatus] = useState('');
  const q = useQuery({ queryKey: ['policies', orgId, status], queryFn: () => api<Page<Policy>>(`orgs/${orgId}/policies?limit=100${status ? `&status=${status}` : ''}`) });
  return (
    <div className="space-y-6">
      <PageHeader title="Policies" subtitle={role === 'policyholder' ? 'Your insurance policies' : 'All policies you are allowed to see'}
        action={<label className="text-sm text-slate-600">Status <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="ml-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm">{FILTERS.map((f) => <option key={f} value={f}>{f || 'All'}</option>)}</select></label>} />
      <Card title="Policy register">
        {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.data.length === 0 ? <Empty title="No policies" hint={role === 'policyholder' || role === 'agent' ? 'Issue one from an accepted quote.' : undefined} /> : (
          <Table head={['Policy', 'Insured', 'Product', 'Sum insured', 'Premium', 'Effective', 'Status']} caption="Policies">
            {q.data!.data.map((p) => (
              <tr key={p.id}><Td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/policies/${p.id}`}>{p.policy_number}</Link></Td><Td>{p.insured_name}</Td><Td>{p.product_name}</Td><Td>{money(p.sum_insured)}</Td><Td>{money(p.premium)}</Td><Td>{p.effective_from} → {p.effective_to}</Td><Td><StatusBadge status={p.effective_status ?? p.status} /></Td></tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
