'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { FormError, SelectField, SubmitButton, TextArea, TextField, useZodForm } from '@/components/Form';
import { useOrg } from '@/components/OrgContext';
import { Card, Empty, ErrorState, Loading, money, PageHeader, StatusBadge, Table, Td } from '@/components/States';
import { api, newIdempotencyKey } from '@/lib/api';
import { explainError } from '@/lib/claims';
import { can, CLAIM_STATUSES, label } from '@/lib/roles';
import { claimSchema } from '@/lib/schemas';
import type { Claim, Page, Policy, PolicyDetail } from '@/lib/types';

function NewClaim({ preset }: { preset: string }) {
  const { orgId } = useOrg(); const qc = useQueryClient(); const router = useRouter(); const key = useRef(newIdempotencyKey());
  const f = useZodForm(claimSchema, { policyId: preset, coverageCode: '', cause: '', incidentDate: '', amountClaimed: '', description: '' });
  const policies = useQuery({ queryKey: ['policies', orgId, 'active'], queryFn: () => api<Page<Policy>>(`orgs/${orgId}/policies?status=active&limit=100`).then((r) => r.data) });
  const detail = useQuery({ queryKey: ['policy', orgId, f.values.policyId], enabled: !!f.values.policyId, queryFn: () => api<{ data: PolicyDetail }>(`orgs/${orgId}/policies/${f.values.policyId}`).then((r) => r.data) });
  const cov = detail.data?.coverages.find((c) => c.code === f.values.coverageCode);
  return (
    <Card title="File a new claim">
      <form noValidate aria-label="New claim" className="grid gap-3 sm:grid-cols-2" onSubmit={f.handleSubmit(async (v) => {
        const r = await api<{ data: Claim }>(`orgs/${orgId}/claims`, { method: 'POST', body: { ...v, description: v.description ?? '' }, headers: { 'idempotency-key': key.current } }).catch((e) => { throw new Error(explainError(e)); });
        key.current = newIdempotencyKey(); void qc.invalidateQueries({ queryKey: ['claims'] }); router.push(`/orgs/${orgId}/claims/${r.data.id}`);
      })}>
        <SelectField label="Policy" name="policyId" value={f.values.policyId!} onChange={(v) => { f.set('policyId', v); f.set('coverageCode', ''); }} error={f.errors.policyId} options={[{ value: '', label: 'Choose…' }, ...(policies.data ?? []).map((p) => ({ value: p.id, label: `${p.policy_number} · ${p.product_name}` }))]} />
        <SelectField label="Coverage" name="coverageCode" value={f.values.coverageCode!} onChange={(v) => f.set('coverageCode', v)} error={f.errors.coverageCode} options={[{ value: '', label: detail.isFetching ? 'Loading…' : 'Choose…' }, ...(detail.data?.coverages ?? []).map((c) => ({ value: c.code, label: c.name }))]} />
        <TextField label="Cause" name="cause" value={f.values.cause!} onChange={(v) => f.set('cause', v)} error={f.errors.cause} hint="e.g. collision, theft, water_damage, illness" />
        <TextField label="Incident date" name="incidentDate" type="date" value={f.values.incidentDate!} onChange={(v) => f.set('incidentDate', v)} error={f.errors.incidentDate} />
        <TextField label="Amount claimed (INR)" name="amountClaimed" value={f.values.amountClaimed!} onChange={(v) => f.set('amountClaimed', v)} error={f.errors.amountClaimed} />
        {cov ? <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600"><p>Limit {money(cov.limit_amount)} · deductible {money(cov.deductible)}</p><p>Excluded: {cov.exclusions.join(', ').replace(/_/g, ' ') || 'none'}</p><p>Documents needed: {cov.required_docs.join(', ').replace(/_/g, ' ')}</p></div> : <div />}
        <div className="sm:col-span-2"><TextArea label="What happened?" name="description" rows={3} value={f.values.description!} onChange={(v) => f.set('description', v)} error={f.errors.description} /></div>
        <div className="sm:col-span-2"><FormError message={f.formError} /><SubmitButton busy={f.submitting}>Submit claim</SubmitButton></div>
      </form>
    </Card>
  );
}

function Claims() {
  const { orgId, role } = useOrg(); const sp = useSearchParams(); const router = useRouter();
  const qText = sp.get('q') ?? ''; const preset = sp.get('new') ?? '';
  const [status, setStatus] = useState(''); const [mine, setMine] = useState(false); const [showNew, setShowNew] = useState(!!preset);
  const qs = new URLSearchParams({ limit: '100', ...(status ? { status } : {}), ...(qText ? { q: qText } : {}), ...(mine ? { assignedToMe: 'true' } : {}) }).toString();
  const q = useQuery({ queryKey: ['claims', orgId, qs], queryFn: () => api<Page<Claim>>(`orgs/${orgId}/claims?${qs}`) });
  return (
    <div className="space-y-6">
      <PageHeader title="Claims" subtitle={role === 'policyholder' ? 'Your claims and their progress' : 'Claims queue'} action={can(role, 'claim:submit') ? <button onClick={() => setShowNew((x) => !x)} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">{showNew ? 'Close form' : 'New claim'}</button> : undefined} />
      {showNew && can(role, 'claim:submit') && <NewClaim preset={preset} />}
      <Card title="All claims" action={<div className="flex flex-wrap items-center gap-2 text-sm">
        {qText && <button className="rounded-full bg-indigo-50 px-3 py-1 text-indigo-700" onClick={() => router.push(`/orgs/${orgId}/claims`)}>Search: {qText} ✕</button>}
        {role === 'claims_officer' && <label className="flex items-center gap-1 text-slate-600"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />Assigned to me</label>}
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-md border border-slate-300 px-2 py-1.5"><option value="">All statuses</option>{CLAIM_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></div>}>
        {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.data.length === 0 ? <Empty title="No claims found" /> : (
          <Table head={['Claim', 'Policy', 'Insured', 'Coverage', 'Incident', 'Claimed', 'Approved', 'Status']} caption="Claims">
            {q.data!.data.map((c) => (
              <tr key={c.id}><Td><Link className="font-medium text-brand-700 hover:underline" href={`/orgs/${orgId}/claims/${c.id}`}>{c.claim_number}</Link></Td><Td>{c.policy_number}</Td><Td>{c.insured_name}</Td><Td>{c.coverage_code}</Td><Td>{c.incident_date}</Td><Td>{money(c.amount_claimed)}</Td><Td>{money(c.approved_amount)}</Td><Td><StatusBadge status={c.status} /></Td></tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

export default function ClaimsPage() { return <Suspense fallback={<Loading />}><Claims /></Suspense>; }
