'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormError, SelectField, SubmitButton, TextField, useZodForm } from '@/components/Form';
import { useOrg } from '@/components/OrgContext';
import { Badge, Button, Card, Empty, ErrorState, Forbidden, Loading, money, PageHeader, StatusBadge, Table, Td } from '@/components/States';
import { api, errorMessage } from '@/lib/api';
import { can } from '@/lib/roles';
import { insuredSchema, quoteSchema } from '@/lib/schemas';
import type { Insured, Page, Product, Quote } from '@/lib/types';

type Risk = Record<string, string | number | boolean>;
const DEFAULT_RISK: Record<Product['line'], Risk> = { motor: { vehicleAgeYears: 3, annualKm: 12000 }, home: { construction: 'brick', floodZone: false }, health: { smoker: false }, travel: { destinationRisk: 'low' } };

function RiskFields({ line, risk, set }: { line: Product['line']; risk: Risk; set: (r: Risk) => void }) {
  const cls = 'mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm';
  if (line === 'motor') return <div className="grid gap-3 sm:grid-cols-2">
    <label className="text-sm font-medium text-slate-700">Vehicle age (years)<input type="number" min={0} max={30} className={cls} value={Number(risk.vehicleAgeYears)} onChange={(e) => set({ ...risk, vehicleAgeYears: Number(e.target.value) })} /></label>
    <label className="text-sm font-medium text-slate-700">Annual km<input type="number" min={0} max={200000} className={cls} value={Number(risk.annualKm)} onChange={(e) => set({ ...risk, annualKm: Number(e.target.value) })} /></label></div>;
  if (line === 'home') return <div className="grid gap-3 sm:grid-cols-2">
    <label className="text-sm font-medium text-slate-700">Construction<select className={cls} value={String(risk.construction)} onChange={(e) => set({ ...risk, construction: e.target.value })}><option value="brick">Brick</option><option value="wood">Wood</option></select></label>
    <label className="mt-6 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={Boolean(risk.floodZone)} onChange={(e) => set({ ...risk, floodZone: e.target.checked })} />In a flood zone</label></div>;
  if (line === 'health') return <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={Boolean(risk.smoker)} onChange={(e) => set({ ...risk, smoker: e.target.checked })} />Smoker</label>;
  return <label className="text-sm font-medium text-slate-700">Destination risk<select className={cls} value={String(risk.destinationRisk)} onChange={(e) => set({ ...risk, destinationRisk: e.target.value })}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>;
}

function InsuredPanel({ insured }: { insured: Insured[] }) {
  const { orgId, role } = useOrg(); const qc = useQueryClient();
  const f = useZodForm(insuredSchema, { fullName: '', email: '', dateOfBirth: '', nationalId: '' });
  const create = useMutation({ mutationFn: (v: unknown) => api(`orgs/${orgId}/insured`, { method: 'POST', body: v }), onSuccess: () => { f.reset(); void qc.invalidateQueries({ queryKey: ['insured'] }); } });
  const verify = useMutation({ mutationFn: (id: string) => api(`orgs/${orgId}/insured/${id}/verify`, { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['insured'] }) });
  return (
    <Card title={role === 'policyholder' ? 'My details' : 'Insured people'}>
      {insured.length > 0 && <ul className="mb-4 divide-y text-sm">{insured.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span><b className="text-slate-800">{i.fullName}</b> <span className="text-slate-500">ID {i.nationalId} · DOB {i.dateOfBirth}</span></span>
          <span className="flex items-center gap-2"><StatusBadge status={i.kycStatus} />{i.kycStatus !== 'verified' && <Button variant="secondary" className="px-2 py-1" disabled={verify.isPending} onClick={() => verify.mutate(i.id)}>Verify identity</Button>}</span>
        </li>))}</ul>}
      {verify.isError && <p role="alert" className="mb-2 text-sm text-red-600">{errorMessage(verify.error)}</p>}
      <form noValidate aria-label="Add insured person" className="grid gap-3 sm:grid-cols-2" onSubmit={f.handleSubmit(async (v) => { await create.mutateAsync(v).catch((e) => { throw new Error(errorMessage(e)); }); })}>
        <TextField label="Full name" name="fullName" value={f.values.fullName!} onChange={(v) => f.set('fullName', v)} error={f.errors.fullName} />
        <TextField label="Email" name="email" type="email" value={f.values.email!} onChange={(v) => f.set('email', v)} error={f.errors.email} />
        <TextField label="Date of birth" name="dateOfBirth" type="date" value={f.values.dateOfBirth!} onChange={(v) => f.set('dateOfBirth', v)} error={f.errors.dateOfBirth} />
        <TextField label="National ID (synthetic)" name="nationalId" value={f.values.nationalId!} onChange={(v) => f.set('nationalId', v)} error={f.errors.nationalId} hint="Only the last 4 digits are kept. IDs ending 0000 fail the mock KYC check." />
        <div className="sm:col-span-2"><FormError message={f.formError} /><SubmitButton busy={f.submitting}>Add insured person</SubmitButton></div>
      </form>
    </Card>
  );
}

function NewQuote({ insured, products }: { insured: Insured[]; products: Product[] }) {
  const { orgId } = useOrg(); const qc = useQueryClient();
  const f = useZodForm(quoteSchema, { insuredId: '', productId: '', sumInsured: '500000', termMonths: '12' });
  const product = products.find((p) => p.id === f.values.productId);
  const [risk, setRisk] = useState<Risk>({}); const [result, setResult] = useState<Quote | null>(null);
  const pick = (id: string) => { f.set('productId', id); const p = products.find((x) => x.id === id); if (p) setRisk(DEFAULT_RISK[p.line]); };
  return (
    <Card title="New quote">
      <form noValidate aria-label="New quote" className="grid gap-3 sm:grid-cols-2" onSubmit={f.handleSubmit(async (v) => {
        const r = await api<{ data: Quote }>(`orgs/${orgId}/quotes`, { method: 'POST', body: { insuredId: v.insuredId, productId: v.productId, sumInsured: v.sumInsured, termMonths: Number(v.termMonths), risk } }).catch((e) => { throw new Error(errorMessage(e)); });
        setResult(r.data); void qc.invalidateQueries({ queryKey: ['quotes'] });
      })}>
        <SelectField label="Insured person" name="insuredId" value={f.values.insuredId!} onChange={(v) => f.set('insuredId', v)} error={f.errors.insuredId} options={[{ value: '', label: 'Choose…' }, ...insured.map((i) => ({ value: i.id, label: `${i.fullName} (${i.kycStatus})` }))]} />
        <SelectField label="Product" name="productId" value={f.values.productId!} onChange={pick} error={f.errors.productId} options={[{ value: '', label: 'Choose…' }, ...products.map((p) => ({ value: p.id, label: `${p.name} (${p.line}, rules ${p.rule_version})` }))]} />
        <TextField label="Sum insured (INR)" name="sumInsured" value={f.values.sumInsured!} onChange={(v) => f.set('sumInsured', v)} error={f.errors.sumInsured} />
        <SelectField label="Term" name="termMonths" value={f.values.termMonths!} onChange={(v) => f.set('termMonths', v)} options={[{ value: '12', label: '12 months' }, { value: '6', label: '6 months' }]} />
        {product && <div className="sm:col-span-2 rounded-xl bg-slate-50 p-3"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Risk details ({product.line})</p><RiskFields line={product.line} risk={risk} set={setRisk} /></div>}
        <div className="sm:col-span-2"><FormError message={f.formError} /><SubmitButton busy={f.submitting}>Get premium</SubmitButton></div>
      </form>
      {result && <QuoteResult q={result} />}
    </Card>
  );
}

function QuoteResult({ q }: { q: Quote }) {
  return (
    <div role="status" className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50/60 p-4 text-sm">
      <div className="flex items-center gap-2"><StatusBadge status={q.status} /><span className="text-lg font-bold text-slate-900">{money(q.premium)}</span><span className="text-slate-500">rules {q.rule_version}, from the Python rating engine</span></div>
      {q.referral_reason && <p className="mt-2 text-amber-800">Referred to an underwriter: {q.referral_reason}</p>}
      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">{Object.entries(q.breakdown ?? {}).map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt className="text-slate-500">{k.replace(/_/g, ' ')}</dt><dd className="font-medium">{String(v)}</dd></div>)}</dl>
    </div>
  );
}

function QuoteList() {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const router = useRouter(); const [reason, setReason] = useState('');
  const q = useQuery({ queryKey: ['quotes', orgId], queryFn: () => api<Page<Quote>>(`orgs/${orgId}/quotes?limit=50`) });
  const issue = useMutation({ mutationFn: (id: string) => api<{ data: { id: string } }>(`orgs/${orgId}/policies`, { method: 'POST', body: { quoteId: id } }), onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['quotes'] }); router.push(`/orgs/${orgId}/policies/${r.data.id}`); } });
  const uw = useMutation({ mutationFn: (v: { id: string; decision: 'accept' | 'decline' }) => api(`orgs/${orgId}/quotes/${v.id}/underwrite`, { method: 'POST', body: { decision: v.decision, reason } }), onSuccess: () => { setReason(''); void qc.invalidateQueries({ queryKey: ['quotes'] }); } });
  const err = issue.error ?? uw.error;
  return (
    <Card title="Quotes">
      {can(role, 'quote:underwrite') && <div className="mb-3"><label className="text-sm font-medium text-slate-700" htmlFor="uw-reason">Underwriting reason (needed to accept or decline a referred quote)</label><input id="uw-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm" placeholder="e.g. Sum insured verified against valuation report" /></div>}
      {err && <p role="alert" className="mb-2 text-sm text-red-600">{errorMessage(err)}</p>}
      {q.isLoading ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.data.length === 0 ? <Empty title="No quotes yet" /> : (
        <Table head={['Insured', 'Product', 'Sum insured', 'Premium', 'Status', 'Valid until', '']} caption="Quotes">
          {q.data!.data.map((x) => (
            <tr key={x.id}><Td>{x.insured_name}</Td><Td>{x.product_name} <Badge>{x.rule_version}</Badge></Td><Td>{money(x.sum_insured)}</Td><Td className="font-semibold">{money(x.premium)}</Td><Td><StatusBadge status={x.status} /></Td><Td>{x.valid_until}</Td>
              <Td>{x.status === 'quoted' && can(role, 'policy:issue') && <Button className="px-3 py-1" disabled={issue.isPending} onClick={() => issue.mutate(x.id)}>Issue policy</Button>}
                {x.status === 'referred' && can(role, 'quote:underwrite') && <span className="flex gap-2"><Button variant="accent" className="px-3 py-1" disabled={uw.isPending || reason.trim().length < 3} onClick={() => uw.mutate({ id: x.id, decision: 'accept' })}>Accept</Button><Button variant="danger" className="px-3 py-1" disabled={uw.isPending || reason.trim().length < 3} onClick={() => uw.mutate({ id: x.id, decision: 'decline' })}>Decline</Button></span>}</Td></tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

export default function QuotesPage() {
  const { orgId, role } = useOrg();
  const insured = useQuery({ queryKey: ['insured', orgId], enabled: can(role, 'quote:create'), queryFn: () => api<Page<Insured>>(`orgs/${orgId}/insured?limit=100`).then((r) => r.data) });
  const products = useQuery({ queryKey: ['products', orgId], enabled: can(role, 'quote:create'), queryFn: () => api<{ data: Product[] }>(`orgs/${orgId}/products`).then((r) => r.data) });
  if (!can(role, 'quote:create') && !can(role, 'quote:underwrite') && role !== 'admin') return <Forbidden what="quotes" />;
  return (
    <div className="space-y-6">
      <PageHeader title="Quotes" subtitle="Premiums are calculated by the Python rating engine. Referred quotes need an underwriter before a policy can be issued." />
      {can(role, 'quote:create') && (insured.isLoading || products.isLoading ? <Loading /> : insured.isError || products.isError ? <ErrorState error={insured.error ?? products.error} /> : (
        <div className="grid gap-6 xl:grid-cols-2"><InsuredPanel insured={insured.data!} /><NewQuote insured={insured.data!} products={products.data!} /></div>
      ))}
      <QuoteList />
    </div>
  );
}
