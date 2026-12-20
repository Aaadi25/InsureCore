'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Trash2, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { useOrg } from '@/components/OrgContext';
import { Badge, Button, Card, Empty, ErrorState, Loading, money, PageHeader, StatusBadge } from '@/components/States';
import { api, errorMessage, newIdempotencyKey } from '@/lib/api';
import { explainError } from '@/lib/claims';
import { claimActions, label } from '@/lib/roles';
import type { ClaimDetail, Member } from '@/lib/types';

const DOC_TYPES = ['invoice', 'photo', 'police_report', 'medical_report', 'id_proof', 'other'] as const;
const input = 'mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm';
interface TimelineItem { id: string; action: string; outcome: string; created_at: string; actor_name: string | null; metadata: Record<string, unknown> }

const toBase64 = (f: File) => new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => bad(new Error('Could not read the file')); r.readAsDataURL(f); });

function Documents({ c }: { c: ClaimDetail }) {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const [docType, setDocType] = useState<string>(c.missingDocuments[0] ?? 'invoice'); const file = useRef<HTMLInputElement>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['claim'] });
  const up = useMutation({
    mutationFn: async () => {
      const f = file.current?.files?.[0]; if (!f) throw new Error('Choose a file first');
      if (f.size > 2 * 1024 * 1024) throw new Error('Files must be 2 MB or smaller');
      return api(`orgs/${orgId}/claims/${c.id}/documents`, { method: 'POST', body: { docType, filename: f.name, contentType: f.type || 'application/octet-stream', contentBase64: await toBase64(f) } });
    },
    onSuccess: () => { if (file.current) file.current.value = ''; void refresh(); },
  });
  const del = useMutation({ mutationFn: (id: string) => api(`orgs/${orgId}/documents/${id}`, { method: 'DELETE' }), onSuccess: () => refresh() });
  const canUpload = claimActions(role, c.status).includes('upload');
  return (
    <Card title="Evidence documents">
      {c.missingDocuments.length > 0 && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Missing: <b>{c.missingDocuments.map(label).join(', ')}</b>. The claim cannot move to review until these are uploaded.</p>}
      {c.documentsHidden ? <p className="text-sm text-slate-500">Your role cannot open claim evidence. Document access is limited to claims, finance, admins and the policyholder.</p> : c.documents.length === 0 ? <Empty title="No documents yet" /> : (
        <ul className="divide-y text-sm">{c.documents.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-2 py-2">
            <span><Badge tone="indigo">{label(d.doc_type)}</Badge> {d.filename} <span className="text-slate-500">({Math.ceil(d.size_bytes / 1024)} KB)</span></span>
            <span className="flex items-center gap-3">
              <a className="inline-flex items-center gap-1 text-brand-700 hover:underline" href={`/api/proxy/orgs/${orgId}/documents/${d.id}/content`} target="_blank" rel="noreferrer"><Download className="h-4 w-4" aria-hidden />View</a>
              {canUpload && <button className="inline-flex items-center gap-1 text-rose-600 hover:underline" onClick={() => del.mutate(d.id)} disabled={del.isPending}><Trash2 className="h-4 w-4" aria-hidden />Remove</button>}
            </span>
          </li>))}</ul>
      )}
      {canUpload && (
        <form aria-label="Upload document" className="mt-4 grid gap-2 sm:grid-cols-[11rem_1fr_auto]" onSubmit={(e) => { e.preventDefault(); up.mutate(); }}>
          <select aria-label="Document type" value={docType} onChange={(e) => setDocType(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2 text-sm">{DOC_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select>
          <input ref={file} aria-label="File" type="file" accept=".pdf,.png,.jpg,.jpeg,.txt" className="text-sm" />
          <Button disabled={up.isPending} className="inline-flex items-center gap-1"><Upload className="h-4 w-4" aria-hidden />Upload</Button>
        </form>)}
      {(up.isError || del.isError) && <p role="alert" className="mt-2 text-sm text-red-600">{up.error instanceof Error && !('status' in up.error) ? up.error.message : errorMessage(up.error ?? del.error)}</p>}
      <p className="mt-2 text-xs text-slate-500">PDF, PNG, JPEG or text, up to 2 MB. Files are stored privately and every view is checked and audited.</p>
    </Card>
  );
}

function Actions({ c }: { c: ClaimDetail }) {
  const { orgId, role } = useOrg(); const qc = useQueryClient(); const acts = claimActions(role, c.status);
  const [assignee, setAssignee] = useState(''); const [rec, setRec] = useState<'approve' | 'reject'>('approve'); const [amt, setAmt] = useState(c.amount_claimed); const [notes, setNotes] = useState('');
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved'); const [reason, setReason] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const settleKey = useRef<string | null>(null); const decideKey = useRef<string | null>(null);
  const members = useQuery({ queryKey: ['members', orgId], enabled: acts.includes('assign') && role === 'admin', queryFn: () => api<{ data: Member[] }>(`orgs/${orgId}/members`).then((r) => r.data.filter((m) => m.role === 'claims_officer')) });
  const run = useMutation({
    mutationFn: async (a: 'assign' | 'assess' | 'decide' | 'appeal' | 'settle') => {
      const base = `orgs/${orgId}/claims/${c.id}`;
      if (a === 'assign') return api(`${base}/assign`, { method: 'POST', body: { version: c.version, ...(assignee ? { assigneeId: assignee } : {}) } });
      if (a === 'assess') return api(`${base}/assessment`, { method: 'POST', body: { recommendation: rec, assessedAmount: amt, notes } });
      if (a === 'decide') { decideKey.current ??= newIdempotencyKey(); return api(`${base}/decision`, { method: 'POST', headers: { 'idempotency-key': decideKey.current }, body: { version: c.version, decision, reason, ...(decision === 'approved' ? { amount: amt } : {}) } }); }
      if (a === 'appeal') return api(`${base}/appeal`, { method: 'POST', body: { reason } });
      // Settlement: the SAME key is reused for retries of this payment, so a double click or a timeout retry can never pay twice.
      settleKey.current ??= newIdempotencyKey();
      return api<{ data: { declined: boolean } }>(`${base}/settlement`, { method: 'POST', headers: { 'idempotency-key': settleKey.current } });
    },
    onSuccess: (r, a) => {
      if (a === 'settle') { settleKey.current = null; setMsg((r as { data: { declined: boolean } }).data.declined ? 'The payment sandbox declined the payment. The claim stays approved; you can try again.' : 'Settlement paid (sandbox).'); }
      if (a === 'decide') decideKey.current = null;
      setReason(''); void qc.invalidateQueries({ queryKey: ['claim'] }); void qc.invalidateQueries({ queryKey: ['claims'] });
    },
  });
  if (!acts.filter((a) => a !== 'upload').length) return null;
  const busy = run.isPending;
  return (
    <Card title="Actions">
      <div className="space-y-5 text-sm">
        {acts.includes('assign') && <div><p className="font-medium text-slate-800">Start review</p><p className="text-slate-500">Checks that all required documents are present. If not, the claim is marked incomplete and the claimant is told what is missing.</p>
          <div className="mt-2 flex gap-2">{role === 'admin' && <select aria-label="Assign to" value={assignee} onChange={(e) => setAssignee(e.target.value)} className="rounded-md border border-slate-300 px-2 py-2"><option value="">Choose officer…</option>{members.data?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>}
            <Button disabled={busy || (role === 'admin' && !assignee)} onClick={() => run.mutate('assign')}>{role === 'admin' ? 'Assign' : 'Assign to me'}</Button></div></div>}
        {acts.includes('assess') && <div className="rounded-xl bg-slate-50 p-3"><p className="font-medium text-slate-800">Assessment</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3"><label>Recommendation<select className={input} value={rec} onChange={(e) => setRec(e.target.value as typeof rec)}><option value="approve">Approve</option><option value="reject">Reject</option></select></label>
            <label>Assessed amount<input className={input} value={amt} onChange={(e) => setAmt(e.target.value)} /></label><label>Notes<input className={input} value={notes} onChange={(e) => setNotes(e.target.value)} /></label></div>
          <Button className="mt-2" variant="secondary" disabled={busy} onClick={() => run.mutate('assess')}>Save assessment</Button></div>}
        {acts.includes('decide') && <div className="rounded-xl bg-indigo-50/60 p-3"><p className="font-medium text-slate-800">Decision {c.status === 'appealed' && <Badge tone="purple">appeal: needs a different officer</Badge>}</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3"><label>Decision<select className={input} value={decision} onChange={(e) => setDecision(e.target.value as typeof decision)}><option value="approved">Approve</option><option value="rejected">Reject</option></select></label>
            {decision === 'approved' && <label>Approved amount<input className={input} value={amt} onChange={(e) => setAmt(e.target.value)} /></label>}<label className={decision === 'approved' ? '' : 'sm:col-span-2'}>Reason<input className={input} value={reason} onChange={(e) => setReason(e.target.value)} /></label></div>
          <Button className="mt-2" disabled={busy || reason.trim().length < 3} onClick={() => run.mutate('decide')}>Record decision</Button>
          <p className="mt-1 text-xs text-slate-500">Eligibility (dates, coverage, exclusions, deductible, remaining limit) is re-checked on the server at this moment. A claim can only be approved once.</p></div>}
        {acts.includes('appeal') && <div><p className="font-medium text-slate-800">Appeal this decision</p><p className="text-slate-500">You can appeal once, within 30 days of the rejection.</p>
          <textarea aria-label="Appeal reason" className={input} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /><Button className="mt-2" disabled={busy || reason.trim().length < 10} onClick={() => run.mutate('appeal')}>Submit appeal</Button></div>}
        {acts.includes('settle') && <div className="rounded-xl bg-teal-50 p-3"><p className="font-medium text-slate-800">Settlement</p><p className="text-slate-500">Pays {money(c.approved_amount)} through the <b>mock payment sandbox</b>. Protected against double payment.</p>
          <Button className="mt-2" variant="accent" disabled={busy} onClick={() => run.mutate('settle')}>Pay settlement</Button></div>}
        {run.isError && <p role="alert" className="text-red-600">{explainError(run.error)}</p>}
        {msg && <p role="status" className="text-teal-800">{msg}</p>}
      </div>
    </Card>
  );
}

export default function ClaimPage() {
  const { orgId } = useOrg(); const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['claim', orgId, id], queryFn: () => api<{ data: ClaimDetail }>(`orgs/${orgId}/claims/${id}`).then((r) => r.data) });
  const tl = useQuery({ queryKey: ['claim', orgId, id, 'timeline'], queryFn: () => api<{ data: TimelineItem[] }>(`orgs/${orgId}/claims/${id}/timeline`).then((r) => r.data) });
  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const c = q.data!;
  return (
    <div className="space-y-6">
      <PageHeader title={c.claim_number} subtitle={`Policy ${c.policy.policy_number} (${c.policy.effective_from} → ${c.policy.effective_to})`} action={<StatusBadge status={c.status} />} />
      <div className="grid gap-4 sm:grid-cols-4">
        {[['Coverage', c.coverage_code], ['Cause', label(c.cause)], ['Incident date', c.incident_date], ['Claimed / approved', `${money(c.amount_claimed)} / ${money(c.approved_amount)}`]].map(([k, v]) => <div key={k} className="rounded-2xl bg-white p-4 shadow-soft"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{k}</p><p className="mt-1 font-semibold text-slate-800">{v}</p></div>)}
      </div>
      {c.description && <Card title="Description"><p className="whitespace-pre-wrap text-sm text-slate-700">{c.description}</p></Card>}
      <div className="grid gap-6 xl:grid-cols-2">
        <div className="space-y-6"><Actions c={c} /><Documents c={c} /></div>
        <div className="space-y-6">
          <Card title="Assessments and decisions">
            {c.assessments.length + c.decisions.length === 0 ? <Empty title="Not assessed yet" /> : <ul className="space-y-2 text-sm">
              {c.assessments.map((a) => <li key={a.id} className="rounded-lg bg-slate-50 p-2">Assessment: <b>{a.recommendation}</b> {money(a.assessed_amount)} {a.notes && <span className="text-slate-500">· {a.notes}</span>}</li>)}
              {c.decisions.map((d) => <li key={d.id} className="rounded-lg bg-indigo-50 p-2">Decision ({d.stage}): <StatusBadge status={d.decision} /> {money(d.amount)} <span className="text-slate-500">· {d.reason}</span></li>)}
              {c.appeal && <li className="rounded-lg bg-violet-50 p-2">Appeal: {c.appeal.reason}</li>}
              {c.payments.map((p) => <li key={p.id} className="rounded-lg bg-teal-50 p-2">Payment {money(p.amount)} <StatusBadge status={p.status} /> <span className="text-slate-500">{p.provider} {p.provider_ref}</span></li>)}
            </ul>}
          </Card>
          <Card title="Timeline (from the audit log)">
            {tl.isLoading ? <Loading /> : tl.isError ? <ErrorState error={tl.error} /> : <ol className="relative space-y-3 border-l border-slate-200 pl-4 text-sm">{tl.data!.map((t) => <li key={t.id}><span className="absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full bg-brand-500" aria-hidden /><p className="font-medium text-slate-800">{label(t.action.replace(/\./g, ' '))} {t.outcome !== 'success' && <Badge tone="red">{t.outcome}</Badge>}</p><p className="text-xs text-slate-500">{t.actor_name ?? 'System'} · {new Date(t.created_at).toLocaleString()}</p></li>)}</ol>}
          </Card>
          <Link href={`/orgs/${orgId}/claims`} className="text-sm text-brand-700 hover:underline">← Back to claims</Link>
        </div>
      </div>
    </div>
  );
}
