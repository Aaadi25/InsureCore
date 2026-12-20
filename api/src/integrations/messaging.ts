import type { Db } from '../db/pool';
import { logger } from '../lib/logger';

/** MOCK email/SMS sandbox: records a masked, de-duplicated outbox row instead of sending. A dedupe key makes retries harmless. */
const mask = (to: string) => (to.includes('@') ? to.replace(/^(.).*(@.*)$/, '$1***$2') : `***${to.slice(-3)}`);
export async function sendMessage(db: Db, m: { orgId: string; channel: 'email' | 'sms'; to: string; template: string; dedupeKey: string }) {
  const r = await db.query(`INSERT INTO message_outbox(org_id,channel,recipient_masked,template,dedupe_key) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [m.orgId, m.channel, mask(m.to), m.template, m.dedupeKey]);
  if (r.rowCount) logger.info({ mock: true, channel: m.channel, template: m.template }, 'MOCK message sandbox');
  return r.rowCount === 1;
}
