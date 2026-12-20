import type { ReactNode } from 'react';
import { errorMessage } from '@/lib/api';
import { label } from '@/lib/roles';

export const Loading = ({ label: l = 'Loading…' }: { label?: string }) => <p role="status" className="py-8 text-center text-sm text-slate-500">{l}</p>;
export const Empty = ({ title, hint }: { title: string; hint?: string }) => <div className="rounded-xl border border-dashed border-slate-300 bg-white/60 py-10 text-center"><p className="font-medium text-slate-700">{title}</p>{hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}</div>;
export const ErrorState = ({ error, onRetry }: { error: unknown; onRetry?: () => void }) => (
  <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
    <p>{errorMessage(error)}</p>{onRetry && <button onClick={onRetry} className="mt-2 rounded-lg border border-red-300 px-2 py-1 text-red-800 hover:bg-red-100">Try again</button>}
  </div>
);
export const Forbidden = ({ what = 'this page' }: { what?: string }) => <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-amber-900"><h2 className="font-semibold">Not available for your role</h2><p className="mt-1 text-sm">Your role does not have access to {what}.</p></div>;
export const Card = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <section className="rounded-2xl border border-slate-200/70 bg-white p-5 shadow-soft"><div className="mb-4 flex items-center justify-between gap-2"><h2 className="font-semibold text-slate-800">{title}</h2>{action}</div>{children}</section>
);
export const PageHeader = ({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>{subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}</div>{action}</div>
);
type Tone = 'slate' | 'green' | 'amber' | 'red' | 'indigo' | 'teal' | 'blue' | 'purple';
const TONES: Record<Tone, string> = { slate: 'bg-slate-100 text-slate-700', green: 'bg-emerald-100 text-emerald-800', amber: 'bg-amber-100 text-amber-800', red: 'bg-rose-100 text-rose-800', indigo: 'bg-indigo-100 text-indigo-800', teal: 'bg-teal-100 text-teal-800', blue: 'bg-sky-100 text-sky-800', purple: 'bg-violet-100 text-violet-800' };
export const Badge = ({ children, tone = 'slate' }: { children: ReactNode; tone?: Tone }) => <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${TONES[tone]}`}>{children}</span>;
const STATUS_TONE: Record<string, Tone> = {
  submitted: 'blue', incomplete: 'amber', under_review: 'indigo', approved: 'teal', rejected: 'red', appealed: 'purple', settled: 'green', withdrawn: 'slate',
  quoted: 'blue', referred: 'amber', accepted: 'green', declined: 'red', expired: 'slate', active: 'green', cancelled: 'red', pending: 'amber', due: 'amber', paid: 'green', succeeded: 'green', failed: 'red', verified: 'green',
};
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? 'slate'}>{label(status)}</Badge>;
export const Button = ({ children, variant = 'primary', ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'accent' }) => {
  const v = { primary: 'bg-brand-600 text-white hover:bg-brand-700', accent: 'bg-accent-600 text-white hover:bg-accent-700', secondary: 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50', danger: 'bg-rose-600 text-white hover:bg-rose-700' }[variant];
  return <button {...p} className={`rounded-lg px-4 py-2 text-sm font-medium shadow-sm disabled:opacity-50 ${v} ${p.className ?? ''}`}>{children}</button>;
};
export const money = (v: string | number | null | undefined) => (v == null ? '—' : Number(v).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }));
export function StatCard({ title, value, icon, gradient, hint }: { title: string; value: ReactNode; icon: ReactNode; gradient: string; hint?: string }) {
  return (
    <div className={`relative overflow-hidden rounded-2xl p-5 text-white shadow-soft ${gradient}`}>
      <div className="flex items-start justify-between"><div><p className="text-sm font-medium text-white/80">{title}</p><p className="mt-2 text-2xl font-bold">{value}</p>{hint && <p className="mt-1 text-xs text-white/70">{hint}</p>}</div><div className="rounded-xl bg-white/20 p-2.5" aria-hidden>{icon}</div></div>
    </div>
  );
}
/** Accessible SVG bar chart (no chart library). */
export function BarChart({ data, title }: { data: { label: string; value: number }[]; title: string }) {
  const max = Math.max(1, ...data.map((d) => d.value)); const w = 100 / Math.max(1, data.length);
  if (!data.length) return <Empty title="No data yet" />;
  return (
    <figure>
      <svg viewBox="0 0 100 60" className="h-48 w-full" role="img" aria-label={`${title}: ${data.map((d) => `${d.label} ${d.value}`).join(', ')}`} preserveAspectRatio="none">
        <defs><linearGradient id="bar" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#6366f1" /><stop offset="100%" stopColor="#14b8a6" /></linearGradient></defs>
        {data.map((d, i) => { const h = (d.value / max) * 50; return <rect key={d.label} x={i * w + w * 0.2} y={55 - h} width={w * 0.6} height={h} rx={1.2} fill="url(#bar)" />; })}
      </svg>
      <figcaption className="mt-2 grid text-center text-xs text-slate-500" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>{data.map((d) => <span key={d.label}>{d.label}<br /><b className="text-slate-700">{d.value}</b></span>)}</figcaption>
    </figure>
  );
}
export function Table({ head, children, caption }: { head: string[]; children: ReactNode; caption?: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200/70">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead className="bg-slate-50"><tr>{head.map((h) => <th key={h} scope="col" className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100 bg-white">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ children, className = '' }: { children: ReactNode; className?: string }) => <td className={`whitespace-nowrap px-4 py-3 text-slate-700 ${className}`}>{children}</td>;
