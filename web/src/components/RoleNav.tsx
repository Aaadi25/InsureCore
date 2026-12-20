'use client';
import { BarChart3, Bell, ClipboardList, FileText, LayoutDashboard, Mail, ScrollText, ShieldCheck, Sparkles, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { navFor, type Icon, type Role } from '@/lib/roles';

const ICONS: Record<Icon, typeof LayoutDashboard> = { dashboard: LayoutDashboard, quotes: FileText, policies: ShieldCheck, claims: ClipboardList, reports: BarChart3, assistant: Sparkles, notifications: Bell, team: Users, invitations: Mail, audit: ScrollText };
export function RoleNav({ orgId, role, onNavigate }: { orgId: string; role: Role; onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="space-y-1">
        {navFor(role).map((n) => {
          const href = `/orgs/${orgId}${n.href}`; const I = ICONS[n.icon];
          const active = n.href === '' ? pathname === href : pathname.startsWith(href);
          return (
            <li key={n.href}>
              <Link href={href} onClick={onNavigate} aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm ${active ? 'bg-white/15 font-semibold text-white shadow-inner ring-1 ring-white/20' : 'text-indigo-200 hover:bg-white/10 hover:text-white'}`}>
                <I className={`h-4 w-4 ${active ? 'text-teal-300' : ''}`} aria-hidden />{n.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
