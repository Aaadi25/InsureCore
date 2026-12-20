import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
let role = 'finance_officer';
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }), useSearchParams: () => new URLSearchParams('next=//evil.com'), usePathname: () => '/orgs/o1/claims', useParams: () => ({ orgId: 'o1', id: 'c1' }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));
vi.mock('@/components/OrgContext', () => ({ useOrg: () => ({ orgId: 'o1', orgName: 'Demo', role, userId: 'u1' }) }));

import { LoginForm } from '@/components/AuthForms';
import { RoleNav } from '@/components/RoleNav';
import { StatusBadge } from '@/components/States';
import ClaimPage from '@/app/orgs/[orgId]/claims/[id]/page';
import * as apiMod from '@/lib/api';
import { explainError } from '@/lib/claims';
import { can, claimActions, navFor } from '@/lib/roles';

describe('LoginForm', () => {
  beforeEach(() => { push.mockClear(); vi.restoreAllMocks(); });
  it('validates on the client before sending anything', async () => {
    const f = vi.spyOn(globalThis, 'fetch');
    render(<LoginForm />);
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    expect(await screen.findAllByText(/required|valid|at least/i)).not.toHaveLength(0);
    expect(f).not.toHaveBeenCalled();
  });
  it('logs in and ignores an open-redirect next param', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: {} }), { status: 200 }));
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/password/i), 'CorrectHorse9!');
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/orgs'));
  });
  it('shows the server error message on bad credentials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } }), { status: 401 }));
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/password/i), 'CorrectHorse9!');
    await userEvent.click(screen.getByRole('button', { name: /log in/i }));
    expect(await screen.findByText(/invalid email or password/i)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('role based navigation', () => {
  const labels = (r: any) => { const { unmount } = render(<RoleNav orgId="o1" role={r} />); const l = screen.getAllByRole('link').map((a) => a.textContent); unmount(); return l; };
  it('admin sees invitations and the audit trail', () => { const l = labels('admin'); expect(l).toContain('Invitations'); expect(l).toContain('Audit trail'); });
  it('policyholder sees only self-service pages', () => { const l = labels('policyholder'); expect(l).toEqual(['Dashboard', 'Quotes', 'Policies', 'Claims', 'Notifications']); });
  it('claims officer has no quotes, reports, invitations or audit', () => { const l = labels('claims_officer'); for (const x of ['Quotes', 'Reports', 'Invitations', 'Audit trail']) expect(l).not.toContain(x); expect(l).toContain('Claims'); });
  it('marks the current page', () => { render(<RoleNav orgId="o1" role="admin" />); expect(screen.getByRole('link', { name: 'Claims' })).toHaveAttribute('aria-current', 'page'); });
  it('permission matrix mirrors the server (separation of duties)', () => {
    expect(can('claims_officer', 'claim:settle')).toBe(false); expect(can('finance_officer', 'claim:decide')).toBe(false);
    expect(can('agent', 'quote:underwrite')).toBe(false); expect(can('policyholder', 'claim:decide')).toBe(false);
    expect(navFor('finance_officer').map((n) => n.label)).toContain('Reports');
  });
});

describe('claim actions per role and status', () => {
  it('only finance can settle, only when approved', () => {
    expect(claimActions('finance_officer', 'approved')).toContain('settle');
    expect(claimActions('finance_officer', 'settled')).not.toContain('settle');
    expect(claimActions('claims_officer', 'approved')).not.toContain('settle');
  });
  it('officers decide only under review or appeal; policyholders appeal only rejections', () => {
    expect(claimActions('claims_officer', 'under_review')).toEqual(expect.arrayContaining(['assess', 'decide', 'upload']));
    expect(claimActions('claims_officer', 'submitted')).toEqual(['assign', 'upload']);
    expect(claimActions('policyholder', 'rejected')).toEqual(['appeal']);
    expect(claimActions('policyholder', 'approved')).toEqual([]);
  });
  it('shows coloured, readable status badges', () => {
    render(<StatusBadge status="under_review" />); expect(screen.getByText('under review').className).toMatch(/indigo/);
  });
  it('explains eligibility rejections in plain words', () => {
    const e = new apiMod.ApiError(422, 'NOT_ELIGIBLE', 'x', { reasons: ['AFTER_EXPIRY', 'EXCLUDED_CAUSE'] });
    expect(explainError(e)).toBe('Not eligible: the incident is after the policy expired; the cause is excluded by the policy.');
  });
});

const claim = { id: 'c1', claim_number: 'CLM-0001', policy_id: 'p1', claimant_user_id: 'h1', coverage_code: 'OWN_DAMAGE', cause: 'collision', incident_date: '2026-11-01', amount_claimed: '1000.00', approved_amount: '900.00', status: 'approved', assigned_to: 'u2', description: '', version: 4, created_at: '2026-11-02',
  policy: { policy_number: 'POL-1', effective_from: '2026-01-01', effective_to: '2027-01-01', status: 'active' }, documents: [], documentsHidden: false, missingDocuments: [], assessments: [], decisions: [], appeal: null, payments: [] };
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe('claim review page', () => {
  beforeEach(() => { vi.restoreAllMocks(); role = 'finance_officer'; });
  afterEach(() => { vi.restoreAllMocks(); });
  it('reuses the same Idempotency-Key when a settlement is retried after a failure', async () => {
    const keys: string[] = [];
    vi.spyOn(apiMod, 'api').mockImplementation(async (p: string, init?: any) => {
      if (p.endsWith('/settlement')) { keys.push(init.headers['idempotency-key']); if (keys.length === 1) throw new apiMod.ApiError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is unavailable. Retry with the same Idempotency-Key.'); return { data: { declined: false } } as any; }
      if (p.endsWith('/timeline')) return { data: [] } as any;
      return { data: claim } as any;
    });
    wrap(<ClaimPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Pay settlement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/provider is unavailable/);
    await userEvent.click(screen.getByRole('button', { name: 'Pay settlement' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Settlement paid/));
    expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]); expect(keys[0]).toMatch(/.{8,}/);
  });
  it('a claims officer gets no settle button and sees missing documents', async () => {
    role = 'claims_officer';
    vi.spyOn(apiMod, 'api').mockImplementation(async (p: string) => (p.endsWith('/timeline') ? { data: [] } : { data: { ...claim, status: 'incomplete', missingDocuments: ['police_report'] } }) as any);
    wrap(<ClaimPage />);
    expect(await screen.findByText(/cannot move to review/)).toHaveTextContent('Missing: police report');
    expect(screen.queryByRole('button', { name: 'Pay settlement' })).toBeNull();
    expect(screen.getByRole('form', { name: 'Upload document' })).toBeInTheDocument();
  });
});

describe('api client', () => {
  it('parses structured errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'No', requestId: 'r1' } }), { status: 403 }));
    await expect(apiMod.api('x')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', requestId: 'r1' });
  });
  it('turns a network failure into a friendly error', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fail'));
    await expect(apiMod.api('x')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
  it('redirects to login on 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'x' } }), { status: 401 }));
    const assign = vi.fn(); const loc = window.location; Object.defineProperty(window, 'location', { value: { ...loc, pathname: '/orgs/o1', assign }, writable: true });
    await expect(apiMod.api('x')).rejects.toBeInstanceOf(apiMod.ApiError);
    expect(assign).toHaveBeenCalledWith('/login?next=%2Forgs%2Fo1');
    Object.defineProperty(window, 'location', { value: loc, writable: true });
  });
});
