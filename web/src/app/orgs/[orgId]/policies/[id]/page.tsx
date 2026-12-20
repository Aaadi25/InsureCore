'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useOrg } from '@/components/OrgContext';
import { Badge, Button, Card, Empty, ErrorState, Loading, money, PageHeader, StatusBadge, Table, Td } from '@/components/States';
import { api, errorMessage, newIdempotencyKey } from '@/lib/api';
import { can } from '@/lib/roles';
import type { PolicyDetail } from '@/lib/types';

const today = () => new Date().toISOString().slice(0, 10);

function Premiums({ p }: { p: PolicyDetail }) {
  const { orgId, role } = useOrg(); const qc = useQueryClient();
  // One key per premium per attempt series: a retry after a timeout reuses it, so the payment is never taken twice.
  const keys = useRef<Record<string, string>>({});
  const pay = useMutation({
    mutationFn: (id: string) => { keys.current[id] ??= newIdempotencyKey(); return api(`orgs/${orgId}/premiums/${id}/pay`, { method: 'POST', headers: { 'idempotency-key': keys.current[id] } }); },
    onSuccess: (_d, id) => { delete keys.current[id]; void qc.invalidateQueries({ queryKey: ['policy'] }); },
  });
  return (
    <Card title="Premiums">
      {p.premiums.length === 0 ? <Empty title="No premiums" /> : (
        <Table head={['Reason', 'Amount', 'Due', 'Status', '']} caption="Premiums">
          {p.premiums.map((x) => <tr key={x.id}><Td>{x.reason}</Td><Td>{money(x.amount)}</Td><Td>{x.due_date}</Td><Td><StatusBadge status={x.status} /></Td>
            <Td>{x.status !== 'paid' && can(role, 'premium:pay') && <Button variant="accent" className="px-3 py-1" disabled={pay.isPending} onClick={() => pay.mutate(x.id)}>Pay (sandbox)</Button>}</Td></tr>)}
        </Table>
      )}
      {pay.isError && <p role="alert" className="mt-2 text-sm text-red-600">{errorMessage(pay.error)} {`Retrying uses the same payment key, so you are never charged twice.`}</p>}
      <p className="mt-2 text-xs text-slate-500">Payments go to the <b>mock payment sandbox</b>. No real money moves.</p>
    </Card>
  );
}

function Endorsements({ p }: { p: PolicyDetail }) {
  const { orgId, role, userId } = useOrg(); const qc = useQueryClient();
  const [kind, setKind] = useState<'sum_insured_change' | 'address_change'>('sum_insured_change'); const [val, setVal] = useState(''); const [date, setDate] = useState(today()); const [reason, setReason] = useState('');
  const done = () => qc.invalidateQueries({ queryKey: ['policy'] });
  const req = useMutation({ mutationFn: () => api(`orgs/${orgId}/policies/${p.id}/endorsements`, { method: 'POST', body: { kind, effectiveDate: date, changes: kind === 'sum_insured_change' ? { sumInsured: val } : { address: val } } }), onSuccess: () => { setVal(''); void done(); } });
  const decide = useMutation({ mutationFn: (v: { id: string; approve: boolean }) => api(`orgs/${orgId}/endorsements/${v.id}/decision`, { method: 'POST', body: { approve: v.approve, reason } }), onSuccess: () => { setReason(''); void done(); } });
  const err = req.error ?? decide.error;
  return (
    <Card title="Endorsements (policy changes)">
      {p.endorsements.length > 0 && <ul className="mb-4 divide-y text-sm">{p.endorsements.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span>{e.kind.replace(/_/g, ' ')}: <b>{Object.values(e.changes).join(', ')}</b> from {e.effective_date} <span className="text-slate-500">(premium change {money(e.premium_delta)})</span></span>
          <span className="flex items-center gap-2"><StatusBadge status={e.status} />{e.status === 'pending' && can(role, 'endorse:approve') && e.requested_by !== userId && <><Button variant="accent" className="px-2 py-1" disabled={reason.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ id: e.id, approve: true })}>Approve</Button><Button variant="danger" className="px-2 py-1" disabled={reason.trim().length < 3 || decide.isPending} onClick={() => decide.mutate({ id: e.id, approve: false })}>Reject</Button></>}</span>
        </li>))}</ul>}
      {can(role, 'endorse:approve') && p.endorsements.some((e) => e.status === 'pending') && <input aria-label="Decision reason" placeholder="Reason for the decision (required)" value={reason} onChange={(e) => setReason(e.target.value)} className="mb-3 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />}
      {can(role, 'endorse:request') && p.effective_status === 'active' && (
        <form aria-label="Request endorsement" className="grid gap-2 sm:grid-cols-[12rem_1fr_10rem_auto]" onSubmit={(e) => { e.preventDefault(); if (val.trim()) req.mutate(); }}>
          <select aria-label="Change type" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="rounded-md border border-slate-300 px-2 py-2 text-sm"><option value="sum_insured_change">Sum insured</option><option value="address_change">Address</option></select>
          <input aria-label="New value" value={val} onChange={(e) => setVal(e.target.value)} placeholder={kind === 'sum_insured_change' ? 'New sum insured, e.g. 750000' : 'New address'} className="rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <input aria-label="Effective date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm" />
          <Button disabled={req.isPending || !val.trim()}>Request</Button>
        </form>)}
      {err && <p role="alert" className="mt-2 text-sm text-red-600">{errorMessage(err)}</p>}
      <p className="mt-2 text-xs text-slate-500">Changes need an underwriter&apos;s approval. The person who requests a change can never approve it.</p>
    </Card>
  );
}

export default function PolicyPage() {
  const { orgId, role } = useOrg(); const { id } = useParams<{ id: string }>(); const router = useRouter();
  const q = useQuery({ queryKey: ['policy', orgId, id], queryFn: () => api<{ data: PolicyDetail }>(`orgs/${orgId}/policies/${id}`).then((r) => r.data) });
  const renew = useMutation({ mutationFn: () => api<{ data: { id: string } }>(`orgs/${orgId}/policies/${id}/renew`, { method: 'POST' }), onSuccess: (r) => router.push(`/orgs/${orgId}/policies/${r.data.id}`) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const p = q.data!;
  return (
    <div className="space-y-6">
      <PageHeader title={p.policy_number} subtitle={`${p.product.name} · ${p.insured.fullName}`} action={<div className="flex items-center gap-2"><StatusBadge status={p.effective_status ?? p.status} />{can(role, 'policy:renew') && <Button variant="secondary" disabled={renew.isPending} onClick={() => renew.mutate()}>Renew</Button>}{can(role, 'claim:submit') && p.effective_status === 'active' && <Link href={`/orgs/${orgId}/claims?new=${p.id}`} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">File a claim</Link>}</div>} />
      {renew.isError && <p role="alert" className="text-sm text-red-600">{errorMessage(renew.error)}</p>}
      <div className="grid gap-4 sm:grid-cols-4">
        {[['Effective', `${p.effective_from} → ${p.effective_to}`], ['Sum insured', money(p.sum_insured)], ['Annual premium', money(p.premium)], ['Insured ID', `${p.insured.nationalId} · KYC ${p.insured.kycStatus}`]].map(([k, v]) => <div key={k} className="rounded-2xl bg-white p-4 shadow-soft"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k}</p><p className="mt-1 font-semibold text-slate-800">{v}</p></div>)}
      </div>
      <Card title="Coverages">
        <Table head={['Coverage', 'Limit', 'Deductible', 'Exclusions', 'Required documents']} caption="Coverages">
          {p.coverages.map((c) => <tr key={c.code}><Td><b>{c.name}</b> <Badge>{c.code}</Badge></Td><Td>{money(c.limit_amount)}</Td><Td>{money(c.deductible)}</Td><Td className="whitespace-normal">{c.exclusions.join(', ').replace(/_/g, ' ') || '—'}</Td><Td className="whitespace-normal">{c.required_docs.join(', ').replace(/_/g, ' ')}</Td></tr>)}
        </Table>
        <p className="mt-2 text-xs text-slate-500">Coverage terms were copied onto the policy when it was issued (rules {p.rule_version}), so later product changes never alter this policy.</p>
      </Card>
      <div className="grid gap-6 xl:grid-cols-2"><Premiums p={p} /><Endorsements p={p} /></div>
    </div>
  );
}
