import request from 'supertest';
import { createApp } from '../src/app';
import { pool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';

export const app = createApp();
export const api = () => request(app);
export async function resetDb() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
}
let n = 0;
export async function signup(orgName = 'Acme') {
  const email = `user${Date.now()}${n++}@example.com`;
  const r = await api().post('/api/v1/auth/signup').send({ email, password: 'correct-horse-battery', name: 'Test User', orgName });
  return { email, orgId: r.body.data.organization.id as string, token: r.body.data.accessToken as string, userId: r.body.data.user.id as string, refresh: r.body.data.refreshToken as string };
}
/** Add a user to an org with a role directly in the DB (the invitation flow is a later slice). */
export async function addMember(orgId: string, role: string) {
  const email = `m${Date.now()}${n++}@example.com`;
  const u = (await pool.query(`INSERT INTO users(email,name,password_hash) VALUES ($1,'M','x') RETURNING id`, [email])).rows[0];
  await pool.query('INSERT INTO memberships(org_id,user_id,role) VALUES ($1,$2,$3)', [orgId, u.id, role]);
  const jwt = (await import('jsonwebtoken')).default;
  const token = jwt.sign({ sid: 's', adm: false }, process.env.JWT_ACCESS_SECRET!, { subject: u.id, expiresIn: 600 });
  return { userId: u.id as string, token };
}
export const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
// ---------- InsureCore fixtures ----------
import http from 'node:http';
/** TEST STUB of the Python rating engine (the real engine is tested in analytics-py/tests). premium = 2% of sum insured per year. */
export const engine = { mode: 'ok' as 'ok' | 'down' | 'hang', calls: [] as any[] };
let stub: http.Server | undefined;
export async function startEngineStub() {
  if (stub) return;
  stub = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b || '{}'); engine.calls.push({ path: req.url, token: req.headers['x-service-token'], body });
      if (engine.mode === 'hang') return;
      if (engine.mode === 'down') { res.writeHead(500).end('{}'); return; }
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/engine/quote') {
        const premium = (Math.round(Number(body.sum_insured) * 2 * body.term_months / 12) / 100).toFixed(2);
        const decision = body.age < 18 ? 'declined' : Number(body.sum_insured) > 2000000 ? 'referred' : 'quoted';
        res.end(JSON.stringify({ premium, rule_version: body.rule_version, decision, reasons: decision === 'quoted' ? [] : ['stub rule'], breakdown: { base: premium } })); return;
      }
      res.end(JSON.stringify({ ok: true, n: (body.claims ?? []).length }));
    });
  });
  await new Promise<void>((r) => stub!.listen(45871, '127.0.0.1', r));
}
export async function stopEngineStub() { if (stub) { stub.closeAllConnections(); await new Promise((r) => stub!.close(r)); stub = undefined; } }

export const P = (orgId: string, path: string) => `/api/v1/orgs/${orgId}${path}`;
export const PRODUCT = { code: 'MOTOR_STD', name: 'Motor Standard', line: 'motor', coverages: [
  { code: 'COLLISION', name: 'Collision damage', limitRatio: 0.5, deductible: '500.00', exclusions: ['racing', 'drunk_driving'], requiredDocs: ['invoice', 'photo'] },
  { code: 'THEFT', name: 'Theft', limitRatio: 1, deductible: '1000.00', exclusions: ['unlocked_vehicle'], requiredDocs: ['police_report'] }] };
export const pdf = Buffer.from('%PDF-1.4 synthetic test document').toString('base64');
export const png = Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');

/** One org with every role, a product, a verified policyholder, and an active policy (sum insured 20,000 => collision limit 10,000). */
export async function world(name = 'Insure Org') {
  await startEngineStub();
  const admin = await signup(name);
  const [agent, underwriter, officer, officer2, finance, holder] = await Promise.all(['agent', 'underwriter', 'claims_officer', 'claims_officer', 'finance_officer', 'policyholder'].map((r) => addMember(admin.orgId, r)));
  const o = admin.orgId;
  const product = (await api().post(P(o, '/products')).set(auth(admin.token)).send(PRODUCT)).body.data;
  const insured = (await api().post(P(o, '/insured')).set(auth(agent!.token)).send({ fullName: 'Pat Synthetic', email: `pat${Date.now()}${Math.random()}@example.test`, dateOfBirth: '1985-04-12', nationalId: String(100000000 + Math.floor(Math.random() * 8e8)), userId: holder!.userId })).body.data;
  await api().post(P(o, `/insured/${insured.id}/verify`)).set(auth(agent!.token));
  const quote = (await api().post(P(o, '/quotes')).set(auth(agent!.token)).send({ insuredId: insured.id, productId: product.id, sumInsured: '20000', termMonths: 12, risk: { vehicleAgeYears: 3, annualKm: 12000 } })).body.data;
  const policy = (await api().post(P(o, '/policies')).set(auth(agent!.token)).send({ quoteId: quote.id })).body.data;
  return { orgId: o, admin, agent: agent!, underwriter: underwriter!, officer: officer!, officer2: officer2!, finance: finance!, holder: holder!, product, insured, quote, policy };
}
export type World = Awaited<ReturnType<typeof world>>;
export const today = () => new Date().toISOString().slice(0, 10);
export async function mkClaim(w: World, extra: object = {}, token = w.holder.token) {
  return api().post(P(w.orgId, '/claims')).set(auth(token)).send({ policyId: w.policy.id, coverageCode: 'COLLISION', cause: 'collision', incidentDate: today(), amountClaimed: '3000.00', description: 'Rear-ended at a junction', ...extra });
}
export const upload = (w: World, claimId: string, docType: string, token = w.holder.token, contentBase64 = docType === 'photo' ? png : pdf, contentType = docType === 'photo' ? 'image/png' : 'application/pdf') =>
  api().post(P(w.orgId, `/claims/${claimId}/documents`)).set(auth(token)).send({ docType, filename: `${docType}.${docType === 'photo' ? 'png' : 'pdf'}`, contentType, contentBase64 });
/** Drive a claim to under_review (complete evidence + assigned to officer) and record an assessment. */
export async function toAssessed(w: World, extra: object = {}, assessed = '2500.00') {
  const c = (await mkClaim(w, extra)).body.data;
  await upload(w, c.id, 'invoice'); await upload(w, c.id, 'photo');
  const a = await api().post(P(w.orgId, `/claims/${c.id}/assign`)).set(auth(w.officer.token)).send({ version: c.version });
  await api().post(P(w.orgId, `/claims/${c.id}/assessment`)).set(auth(w.officer.token)).send({ recommendation: 'approve', assessedAmount: assessed, notes: 'Garage invoice checked' });
  return a.body.data;
}
export async function toApproved(w: World, amount?: string, extra: object = {}) {
  const c = await toAssessed(w, extra);
  const d = await api().post(P(w.orgId, `/claims/${c.id}/decision`)).set(auth(w.officer.token)).send({ version: c.version, decision: 'approved', reason: 'Covered collision', ...(amount ? { amount } : {}) });
  return d.body.data;
}

export async function readStream(url: string, headers: Record<string, string>, ms: number, until?: (txt: string) => boolean) {
  const ac = new AbortController(); let txt = '';
  const res = await fetch(url, { headers, signal: ac.signal });
  const reader = res.body!.getReader(); const dec = new TextDecoder();
  const timer = setTimeout(() => ac.abort(), ms);
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; txt += dec.decode(value); if (until?.(txt)) break; } } catch { /* aborted */ }
  clearTimeout(timer); ac.abort(); return txt;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(fn: () => Promise<T | undefined | false>, ms = 6000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error('timeout waiting for condition'); await sleep(50); }
}
