import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { pool } from '../db/pool';
import { AppError } from './errors';

/**
 * Idempotency-Key support for unsafe POSTs. First call stores the response; a replay with the same key + same body returns the
 * stored response (header Idempotent-Replayed: true) and never re-executes. Same key + different body => 422.
 * A key whose first call is still running => 409. Failed calls (4xx/5xx) release the key so the client can retry.
 */
export const idempotent = (route: string, opts: { required?: boolean } = {}): RequestHandler => async (req, res, next) => {
  const key = req.header('idempotency-key');
  if (!key) return opts.required ? next(new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header for this operation')) : next();
  if (!/^[\w-]{8,100}$/.test(key)) return next(new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be 8-100 characters [A-Za-z0-9_-]'));
  try {
    const orgId = req.member!.orgId; const userId = req.auth!.userId;
    const hash = createHash('sha256').update(`${req.originalUrl}|${JSON.stringify(req.body ?? {})}`).digest('hex');
    const ins = await pool.query(`INSERT INTO idempotency_keys(org_id,key,user_id,route,request_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING key`, [orgId, key, userId, route, hash]);
    if (!ins.rowCount) {
      const row = (await pool.query('SELECT * FROM idempotency_keys WHERE org_id=$1 AND key=$2', [orgId, key])).rows[0];
      if (!row || row.user_id !== userId || row.route !== route || row.request_hash !== hash) return next(new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request'));
      if (row.status_code == null) return next(new AppError(409, 'REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed'));
      res.setHeader('idempotent-replayed', 'true');
      res.status(row.status_code).json(row.response); return;
    }
    const json = res.json.bind(res);
    res.json = (b: any) => {
      const done = res.statusCode < 400
        ? pool.query('UPDATE idempotency_keys SET status_code=$3, response=$4 WHERE org_id=$1 AND key=$2', [orgId, key, res.statusCode, JSON.stringify(b)])
        : pool.query('DELETE FROM idempotency_keys WHERE org_id=$1 AND key=$2', [orgId, key]);
      done.catch(() => {}).finally(() => json(b));
      return res;
    };
    next();
  } catch (e) { next(e); }
};
