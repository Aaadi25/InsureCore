'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, Menu, Search, Shield } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/roles';
import type { Me } from '@/lib/types';
import { OrgContext } from './OrgContext';
import { RoleNav } from './RoleNav';
import { ErrorState, Loading } from './States';
import { useLiveEvents } from './useLiveEvents';

export function OrgShell({ children }: { children: ReactNode }) {
  const { orgId } = useParams<{ orgId: string }>();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ data: Me }>('auth/me').then((r) => r.data) });
  const qc = useQueryClient(); const router = useRouter(); const [open, setOpen] = useState(false); const [q, setQ] = useState('');
  useLiveEvents(orgId, (type) => {
    if (type.startsWith('claim')) { void qc.invalidateQueries({ queryKey: ['claims'] }); void qc.invalidateQueries({ queryKey: ['claim'] }); void qc.invalidateQueries({ queryKey: ['dashboard'] }); }
    if (type === 'notification.created') void qc.invalidateQueries({ queryKey: ['notifications'] });
  });
  if (me.isLoading) return <Loading label="Loading your workspace…" />;
  if (me.isError) return <div className="p-6"><ErrorState error={me.error} onRetry={() => me.refetch()} /></div>;
  const m = me.data!.memberships.find((x) => x.org_id === orgId);
  if (!m) return <div className="mx-auto max-w-md p-8 text-center"><h1 className="text-xl font-semibold">Organization not found</h1><p className="mt-2 text-sm text-slate-600">You are not a member of this organization.</p><Link className="mt-4 inline-block text-brand-700 underline" href="/orgs">Choose another organization</Link></div>;
  const signOut = async () => { await fetch('/api/auth/logout', { method: 'POST' }); qc.clear(); router.push('/login'); };
  const initials = me.data!.user.name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  return (
    <OrgContext.Provider value={{ orgId, orgName: m.name, role: m.role, userId: me.data!.user.id }}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:p-2">Skip to content</a>
      <div className="min-h-screen md:flex">
        <aside id="sidebar" className={`${open ? 'block' : 'hidden'} w-full bg-gradient-to-b from-brand-900 to-brand-950 p-4 text-white md:sticky md:top-0 md:block md:h-screen md:w-64 md:shrink-0`}>
          <div className="mb-8 flex items-center gap-2 px-2"><div className="rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 p-2"><Shield className="h-5 w-5" aria-hidden /></div><div><p className="text-lg font-bold leading-tight">InsureCore</p><p className="text-xs text-indigo-300">{m.name}</p></div></div>
          <RoleNav orgId={orgId} role={m.role} onNavigate={() => setOpen(false)} />
          <div className="mt-8 space-y-2 border-t border-white/10 px-2 pt-4 text-sm">
            {me.data!.memberships.length > 1 && <Link href="/orgs" className="block text-indigo-200 hover:text-white">Switch organization</Link>}
            {me.data!.isPlatformAdmin && <Link href="/admin" className="block text-indigo-200 hover:text-white">Platform admin</Link>}
            <p className="text-xs text-indigo-300">Synthetic data only · mocks labelled</p>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-slate-200/70 bg-white/80 px-4 py-3 backdrop-blur md:px-8">
            <button aria-expanded={open} aria-controls="sidebar" aria-label="Toggle menu" onClick={() => setOpen((o) => !o)} className="rounded-lg border p-2 md:hidden"><Menu className="h-4 w-4" /></button>
            <form role="search" className="relative max-w-md flex-1" onSubmit={(e) => { e.preventDefault(); router.push(`/orgs/${orgId}/claims?q=${encodeURIComponent(q.trim())}`); }}>
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
              <input aria-label="Search claims by claim or policy number" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search claim or policy number…" className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm focus:border-brand-500 focus:bg-white" />
            </form>
            <div className="ml-auto flex items-center gap-3">
              <div className="hidden text-right sm:block"><p className="text-sm font-medium text-slate-800">{me.data!.user.name}</p><p className="text-xs text-slate-500">{ROLE_LABEL[m.role]}</p></div>
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-brand-600 to-accent-500 text-sm font-semibold text-white" aria-hidden>{initials}</div>
              <button onClick={signOut} aria-label="Sign out" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><LogOut className="h-4 w-4" /></button>
            </div>
          </header>
          <main id="main" className="flex-1 p-4 md:p-8" tabIndex={-1}>{children}</main>
        </div>
      </div>
    </OrgContext.Provider>
  );
}
