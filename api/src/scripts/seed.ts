// Synthetic demo data for InsureCore. Usage: DATABASE_URL=... npm run seed   (re-runnable: exits early if already seeded)
// Everything goes through the REAL API in-process (validation, eligibility, state machine, audit, idempotency) except quote
// rating: seed quotes carry premiums precomputed with engine rules v1 (see analytics-py/sample_data/quote_examples.json),
// so seeding does not need the Python service. All people are fictional; *.test addresses never receive mail.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
process.env.JWT_ACCESS_SECRET ??= randomBytes(32).toString('hex');
process.env.AI_ENABLED ??= 'true';
const { default: argon2 } = await import('argon2');
const { default: jwt } = await import('jsonwebtoken');
const { pool } = await import('../db/pool');
const { createApp } = await import('../app');

const PASSWORD = process.env.SEED_PASSWORD ?? 'Demo-Passw0rd-2026!';
const D = 'insurecore.test';
const PEOPLE = [
  ['admin', 'Asha Admin', 'admin'], ['agent', 'Arjun Agent', 'agent'], ['underwriter', 'Uma Underwriter', 'underwriter'],
  ['claims', 'Chirag Claims', 'claims_officer'], ['claims2', 'Kavya Claims', 'claims_officer'], ['finance', 'Farah Finance', 'finance_officer'],
  ['holder', 'Priya Policyholder', 'policyholder'], ['holder2', 'Rohan Policyholder', 'policyholder'],
] as const;

async function main() {
  if ((await pool.query('SELECT 1 FROM users WHERE email=$1', [`admin@${D}`])).rowCount) { print(); return; }
  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  const org = (await pool.query(`INSERT INTO organizations(name,slug) VALUES ('InsureCore Demo','insurecore-demo') RETURNING id`)).rows[0].id as string;
  const u: Record<string, { id: string; token: string }> = {};
  for (const [key, name, role] of PEOPLE) {
    const id = (await pool.query('INSERT INTO users(email,name,password_hash) VALUES ($1,$2,$3) RETURNING id', [`${key}@${D}`, name, hash])).rows[0].id;
    await pool.query('INSERT INTO memberships(org_id,user_id,role) VALUES ($1,$2,$3)', [org, id, role]);
    u[key] = { id, token: jwt.sign({ sid: 'seed', adm: false }, process.env.JWT_ACCESS_SECRET!, { subject: id, expiresIn: 900 }) };
  }
  // second tenant (isolation demo)
  const org2 = (await pool.query(`INSERT INTO organizations(name,slug) VALUES ('Northwind Mutual','northwind-mutual') RETURNING id`)).rows[0].id;
  const o2 = (await pool.query('INSERT INTO users(email,name,password_hash) VALUES ($1,$2,$3) RETURNING id', [`other-admin@${D}`, 'Omar Otherorg', hash])).rows[0].id;
  await pool.query(`INSERT INTO memberships(org_id,user_id,role) VALUES ($1,$2,'admin')`, [org2, o2]);

  const server = createApp().listen(0); const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/orgs/${org}`;
  const call = async (who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${u[who]!.token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(j.error ?? j)}`);
    return j.data;
  };
  try {
    const motor = await call('admin', 'POST', '/products', { code: 'MOTOR_STD', name: 'Motor Standard', line: 'motor', coverages: [
      { code: 'COLLISION', name: 'Collision damage', limitRatio: 0.5, deductible: '500.00', exclusions: ['racing', 'drunk_driving'], requiredDocs: ['invoice', 'photo'] },
      { code: 'THEFT', name: 'Vehicle theft', limitRatio: 1, deductible: '1000.00', exclusions: ['unlocked_vehicle'], requiredDocs: ['police_report'] }] });
    const home = await call('admin', 'POST', '/products', { code: 'HOME_PLUS', name: 'Home Plus', line: 'home', coverages: [
      { code: 'FIRE', name: 'Fire and smoke', limitRatio: 1, deductible: '2500.00', exclusions: ['arson_by_insured'], requiredDocs: ['invoice', 'photo'] },
      { code: 'FLOOD', name: 'Flood', limitRatio: 0.4, deductible: '5000.00', exclusions: [], requiredDocs: ['photo'] }] });
    await call('admin', 'POST', '/products', { code: 'HEALTH_BASIC', name: 'Health Basic', line: 'health', coverages: [{ code: 'HOSPITAL', name: 'Hospitalisation', limitRatio: 1, deductible: '1000.00', exclusions: ['cosmetic'], requiredDocs: ['medical_report', 'invoice'] }] });
    await call('admin', 'POST', '/products', { code: 'TRAVEL_LITE', name: 'Travel Lite', line: 'travel', coverages: [{ code: 'BAGGAGE', name: 'Lost baggage', limitRatio: 0.2, deductible: '100.00', exclusions: [], requiredDocs: ['invoice'] }] });

    const priya = await call('agent', 'POST', '/insured', { fullName: 'Priya Policyholder', email: `holder@${D}`, dateOfBirth: '1985-04-12', nationalId: '482915736', userId: u.holder!.id });
    const rohan = await call('agent', 'POST', '/insured', { fullName: 'Rohan Policyholder', email: `holder2@${D}`, dateOfBirth: '1993-09-03', nationalId: '771204593', userId: u.holder2!.id });
    for (const i of [priya, rohan]) await call('agent', 'POST', `/insured/${i.id}/verify`);

    // precomputed with engine v1: motor 20,000 age 41 = 500.00; home 350,000 brick = 630.00; motor 15,000 age 33 = 375.00
    const mkQuote = async (insured: string, product: string, sum: string, premium: string, risk: object) => (await pool.query(
      `INSERT INTO quotes(org_id,insured_id,product_id,created_by,sum_insured,term_months,risk,premium,breakdown,rule_version,status,valid_until) VALUES ($1,$2,$3,$4,$5,12,$6,$7,$8,'v1','quoted',current_date + 30) RETURNING id`,
      [org, insured, product, u.agent!.id, sum, risk, premium, { source: 'seed: precomputed with engine v1' }])).rows[0].id;
    const issue = async (quoteId: string) => {
      const p = await call('agent', 'POST', '/policies', { quoteId });
      await pool.query(`UPDATE policies SET effective_from = current_date - 150, effective_to = current_date + 215 WHERE id=$1`, [p.id]); // synthetic history
      return p;
    };
    const pMotor = await issue(await mkQuote(priya.id, motor.id, '20000', '500.00', { vehicleAgeYears: 3, annualKm: 12000 }));
    const pHome = await issue(await mkQuote(priya.id, home.id, '350000', '630.00', { construction: 'brick', floodZone: false }));
    const pRohan = await issue(await mkQuote(rohan.id, motor.id, '15000', '375.00', { vehicleAgeYears: 5, annualKm: 15000 }));
    await mkQuote(rohan.id, home.id, '120000', '216.00', { construction: 'brick', floodZone: false }); // open quote for the agent demo

    const pdf = Buffer.from('%PDF-1.4 synthetic invoice for demo').toString('base64');
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex').toString('base64');
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const claim = async (who: string, policyId: string, coverageCode: string, cause: string, ago: number, amount: string, description: string) =>
      call(who, 'POST', '/claims', { policyId, coverageCode, cause, incidentDate: day(ago), amountClaimed: amount, description });
    const docs = async (who: string, id: string, types: string[]) => { for (const t of types) await call(who, 'POST', `/claims/${id}/documents`, { docType: t, filename: `${t}.${t === 'photo' ? 'png' : 'pdf'}`, contentType: t === 'photo' ? 'image/png' : 'application/pdf', contentBase64: t === 'photo' ? png : pdf }); };
    const review = async (id: string, assessed: string) => {
      const c = await call('claims', 'POST', `/claims/${id}/assign`, { version: (await call('claims', 'GET', `/claims/${id}`)).version });
      await call('claims', 'POST', `/claims/${id}/assessment`, { recommendation: 'approve', assessedAmount: assessed, notes: 'Synthetic garage estimate verified' });
      return c;
    };
    const decide = async (id: string, decision: 'approved' | 'rejected', reason: string) => call('claims', 'POST', `/claims/${id}/decision`, { version: (await call('claims', 'GET', `/claims/${id}`)).version, decision, reason });

    const c1 = await claim('holder', pMotor.id, 'COLLISION', 'collision', 70, '4200.00', 'Rear-ended at a traffic signal on FC Road; bumper and tail lamp replaced.');
    await docs('holder', c1.id, ['invoice', 'photo']); await review(c1.id, '3900.00'); await decide(c1.id, 'approved', 'Covered collision, invoice verified');
    await call('finance', 'POST', `/claims/${c1.id}/settlement`, undefined, { 'Idempotency-Key': `seed-settle-${c1.id}` });
    const c2 = await claim('holder', pMotor.id, 'COLLISION', 'hail', 40, '2600.00', 'Hailstones dented the roof and bonnet during the storm in Pune.');
    await docs('holder', c2.id, ['invoice', 'photo']); await review(c2.id, '2400.00'); await decide(c2.id, 'approved', 'Hail damage covered');
    const c3 = await claim('holder2', pRohan.id, 'COLLISION', 'pothole', 20, '1800.00', 'Front wheel and suspension damaged by a deep pothole near Hadapsar.');
    await docs('holder2', c3.id, ['invoice', 'photo']); await review(c3.id, '1700.00');
    const c4 = await claim('holder2', pRohan.id, 'COLLISION', 'parking_scrape', 10, '950.00', 'Scraped by a shopping trolley in the Phoenix mall parking lot.');
    await docs('holder2', c4.id, ['invoice']);
    await call('claims', 'POST', `/claims/${c4.id}/assign`, { version: (await call('claims', 'GET', `/claims/${c4.id}`)).version }); // -> incomplete (photo missing)
    const c5 = await claim('holder', pHome.id, 'FIRE', 'electrical_fire', 30, '18000.00', 'Kitchen fire from a short circuit; cabinets and chimney damaged.');
    await docs('holder', c5.id, ['invoice', 'photo']); await review(c5.id, '15000.00'); await decide(c5.id, 'rejected', 'Wiring fault pre-dated the policy per inspection report');
    await claim('holder', pMotor.id, 'THEFT', 'theft', 3, '9000.00', 'Side mirrors stolen overnight from the society parking.');
    // spread creation dates over months for the dashboard chart (synthetic history)
    for (const [id, m] of [[c1.id, 4], [c2.id, 2], [c5.id, 1]] as const) await pool.query(`UPDATE claims SET created_at = created_at - make_interval(months => $2) WHERE id=$1`, [id, m]);
    const prem = (await pool.query(`SELECT id FROM premiums WHERE policy_id=$1`, [pMotor.id])).rows[0].id;
    await call('holder', 'POST', `/premiums/${prem}/pay`, undefined, { 'Idempotency-Key': `seed-prem-${prem}` });
    await new Promise((r) => setTimeout(r, 300)); // let background AI indexing finish
  } finally { server.close(); }
  print();
}
function print() {
  console.log(`\nInsureCore demo data ready. Password for every demo user: ${PASSWORD}`);
  for (const [key, , role] of PEOPLE) console.log(`  ${role.padEnd(16)} ${key}@${D}`);
  console.log(`  ${'admin (tenant 2)'.padEnd(16)} other-admin@${D}`);
}
await main().finally(() => pool.end());
process.exit(0); // Redis clients (realtime/queue) may still be retrying in the background; seeding is done
