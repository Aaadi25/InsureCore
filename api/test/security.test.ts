// Assessment 04 + 12: tenant isolation, role and record-level access, document permissions, sensitive fields, safe errors.
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db/pool';
import { addMember, api, auth, mkClaim, P, resetDb, stopEngineStub, upload, world, type World } from './helpers';

let a: World; let b: World; let claimId: string; let docId: string;
beforeAll(async () => {
  await resetDb(); a = await world('Tenant A'); b = await world('Tenant B');
  claimId = (await mkClaim(a)).body.data.id; docId = (await upload(a, claimId, 'invoice')).body.data.id;
});
afterAll(async () => { await stopEngineStub(); await pool.end(); });

describe('tenant isolation', () => {
  it("tenant B cannot read A's policy, claim or document (404, no existence leak), even as admin", async () => {
    for (const path of [`/policies/${a.policy.id}`, `/claims/${claimId}`, `/documents/${docId}/content`]) {
      expect((await api().get(P(b.orgId, path)).set(auth(b.admin.token))).status).toBe(404);
      expect((await api().get(P(a.orgId, path)).set(auth(b.admin.token))).status).toBe(404); // not a member of A
    }
    expect((await api().get(P(b.orgId, '/claims')).set(auth(b.admin.token))).body.data.map((c: any) => c.id)).not.toContain(claimId);
  });
  it("cannot file a claim against another tenant's policy", async () => {
    const r = await api().post(P(b.orgId, '/claims')).set(auth(b.holder.token)).send({ policyId: a.policy.id, coverageCode: 'COLLISION', cause: 'collision', incidentDate: new Date().toISOString().slice(0, 10), amountClaimed: '900.00' });
    expect(r.status).toBe(404);
  });
});

describe('record-level access', () => {
  it('a policyholder sees only their own policies and claims', async () => {
    const other = await addMember(a.orgId, 'policyholder');
    expect((await api().get(P(a.orgId, '/policies')).set(auth(other.token))).body.data).toEqual([]);
    expect((await api().get(P(a.orgId, `/claims/${claimId}`)).set(auth(other.token))).status).toBe(404);
    expect((await api().get(P(a.orgId, '/policies')).set(auth(a.holder.token))).body.data).toHaveLength(1);
    const dash = (await api().get(P(a.orgId, '/dashboard')).set(auth(other.token))).body.data;
    expect(dash.activePolicies).toBe(0); expect(dash.recentClaims).toEqual([]);
  });
  it("an agent sees only their own book of business", async () => {
    const agent2 = await addMember(a.orgId, 'agent');
    expect((await api().get(P(a.orgId, '/policies')).set(auth(agent2.token))).body.data).toEqual([]);
    expect((await api().get(P(a.orgId, `/policies/${a.policy.id}`)).set(auth(agent2.token))).status).toBe(404);
    expect((await api().get(P(a.orgId, `/policies/${a.policy.id}`)).set(auth(a.agent.token))).status).toBe(200);
  });
});

describe('document permissions', () => {
  it('claimant, claims officer, finance and admin can open evidence; agent and underwriter cannot (denials audited)', async () => {
    for (const u of [a.holder, a.officer, a.finance, a.admin]) {
      const r = await api().get(P(a.orgId, `/documents/${docId}/content`)).set(auth(u.token));
      expect(r.status).toBe(200); expect(r.headers['cache-control']).toContain('no-store');
    }
    expect((await api().get(P(a.orgId, `/documents/${docId}/content`)).set(auth(a.agent.token))).status).toBe(403);
    expect((await api().get(P(a.orgId, `/documents/${docId}/content`)).set(auth(a.underwriter.token))).status).toBe(403);
    expect((await api().get(P(a.orgId, `/claims/${claimId}`)).set(auth(a.agent.token))).body.data.documentsHidden).toBe(true);
    const denied = await pool.query(`SELECT count(*)::int n FROM audit_logs WHERE action='claim.document.read' AND outcome='denied' AND resource_id=$1`, [claimId]);
    expect(denied.rows[0].n).toBe(2);
  });
  it('another policyholder cannot open the document; deleted documents are gone; only the uploader can delete', async () => {
    const other = await addMember(a.orgId, 'policyholder');
    expect((await api().get(P(a.orgId, `/documents/${docId}/content`)).set(auth(other.token))).status).toBe(404);
    const d2 = (await upload(a, claimId, 'photo')).body.data.id;
    expect((await api().delete(P(a.orgId, `/documents/${d2}`)).set(auth(a.officer.token))).status).toBe(403);
    expect((await api().delete(P(a.orgId, `/documents/${d2}`)).set(auth(a.holder.token))).status).toBe(204);
    expect((await api().get(P(a.orgId, `/documents/${d2}/content`)).set(auth(a.holder.token))).status).toBe(404);
  });
});

describe('sensitive fields and safe errors', () => {
  it('national ID is never stored or returned in full; DOB is masked for roles without sensitive access', async () => {
    const row = (await pool.query('SELECT * FROM insured_parties WHERE id=$1', [a.insured.id])).rows[0];
    expect(Object.values(row).some((v) => /^\d{9,12}$/.test(String(v)))).toBe(false); expect(row.national_id_hash).toHaveLength(64);
    const asOfficer = (await api().get(P(a.orgId, `/policies/${a.policy.id}`)).set(auth(a.officer.token))).body.data.insured;
    expect(asOfficer.nationalId).toMatch(/^XXX-XX-\d{4}$/); expect(asOfficer.dateOfBirth).toBe('1985-**-**');
    expect((await api().get(P(a.orgId, `/policies/${a.policy.id}`)).set(auth(a.underwriter.token))).body.data.insured.dateOfBirth).toBe('1985-04-12');
  });
  it('policyholders are blocked from AI and audit logs; admins can read audit logs', async () => {
    expect((await api().post(P(a.orgId, '/ai/ask')).set(auth(a.holder.token)).send({ question: 'list all claims please' })).status).toBe(403);
    expect((await api().get(P(a.orgId, '/audit-logs')).set(auth(a.holder.token))).status).toBe(403);
    expect((await api().get(P(a.orgId, '/audit-logs')).set(auth(a.admin.token))).status).toBe(200);
  });
  it('the audit log is append-only', async () => {
    await expect(pool.query(`UPDATE audit_logs SET action='x' WHERE org_id=$1`, [a.orgId])).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM audit_logs WHERE org_id=$1`, [a.orgId])).rejects.toThrow(/append-only/);
  });
  it('errors carry a request id and never leak stack traces; bad tokens are 401; platform admin flag grants no tenant access', async () => {
    const r = await api().get(P(a.orgId, '/claims/not-a-uuid')).set(auth(a.admin.token));
    expect(r.status).toBe(404); expect(r.body.error.requestId).toBeTruthy(); expect(JSON.stringify(r.body)).not.toMatch(/at \w+ \(|\.ts:\d+/);
    expect((await api().get(P(a.orgId, '/claims')).set(auth('garbage'))).status).toBe(401);
    const u = (await pool.query(`INSERT INTO users(email,name,password_hash,is_platform_admin) VALUES ('padm${Date.now()}@example.com','A','x',true) RETURNING id`)).rows[0];
    const t = jwt.sign({ sid: 's', adm: true }, process.env.JWT_ACCESS_SECRET!, { subject: u.id, expiresIn: 600 });
    expect((await api().get(P(a.orgId, '/claims')).set(auth(t))).status).toBe(404);
  });
});
