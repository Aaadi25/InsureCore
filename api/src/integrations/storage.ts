import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import { pool } from '../db/pool';

export interface Storage {
  presignPut(key: string, contentType: string, size: number): Promise<string>;
  presignGet(key: string, filename: string): Promise<string>;
  head(key: string): Promise<{ size: number } | null>;
  remove(key: string): Promise<void>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  readonly kind: 's3' | 'db-mock';
}
export const PUT_EXPIRES = 300;
/** S3-compatible (AWS S3, MinIO, R2). Files go browser -> bucket directly via presigned URLs; the API never proxies bytes. */
export class S3Storage implements Storage {
  readonly kind = 's3' as const;
  private c = new S3Client({ region: config.S3_REGION, endpoint: config.S3_ENDPOINT, forcePathStyle: !!config.S3_ENDPOINT,
    credentials: { accessKeyId: config.S3_ACCESS_KEY_ID!, secretAccessKey: config.S3_SECRET_ACCESS_KEY! }, maxAttempts: 2, requestHandler: { requestTimeout: 5000 } as any });
  private bucket = config.S3_BUCKET!;
  presignPut(key: string, contentType: string, size: number) { return getSignedUrl(this.c, new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType, ContentLength: size }), { expiresIn: PUT_EXPIRES }); }
  presignGet(key: string, filename: string) {
    const safe = filename.replace(/[^\w. -]/g, '_');
    return getSignedUrl(this.c, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: `attachment; filename="${safe}"` }), { expiresIn: 300 });
  }
  async head(key: string) {
    try { const r = await this.c.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key })); return { size: Number(r.ContentLength ?? 0) }; }
    catch (e: any) { if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return null; throw e; }
  }
  async remove(key: string) { await this.c.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key })); }
  async put(key: string, body: Buffer, contentType: string) { await this.c.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: 'AES256' })); }
  async get(key: string) {
    try { const r = await this.c.send(new GetObjectCommand({ Bucket: this.bucket, Key: key })); return Buffer.from(await r.Body!.transformToByteArray()); }
    catch (e: any) { if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NoSuchKey') return null; throw e; }
  }
}
/** MOCK object storage (Postgres table object_blobs) used when no bucket is configured: demo/CI only, clearly labelled. */
export class DbStorage implements Storage {
  readonly kind = 'db-mock' as const;
  async presignPut(): Promise<string> { throw new Error('presign not supported by db-mock storage'); }
  async presignGet(): Promise<string> { throw new Error('presign not supported by db-mock storage'); }
  async head(key: string) { const r = await pool.query('SELECT length(content)::int n FROM object_blobs WHERE key=$1', [key]); return r.rowCount ? { size: r.rows[0].n } : null; }
  async remove(key: string) { await pool.query('DELETE FROM object_blobs WHERE key=$1', [key]); }
  async put(key: string, body: Buffer, contentType: string) { await pool.query('INSERT INTO object_blobs(key,content,content_type) VALUES ($1,$2,$3) ON CONFLICT (key) DO NOTHING', [key, body, contentType]); }
  async get(key: string) { const r = await pool.query('SELECT content FROM object_blobs WHERE key=$1', [key]); return r.rowCount ? (r.rows[0].content as Buffer) : null; }
}
let current: Storage | null | undefined;
export function getStorage(): Storage {
  if (!current) current = config.S3_BUCKET && config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY ? new S3Storage() : new DbStorage();
  return current;
}
export const setStorage = (s: Storage | null | undefined) => { current = s; };
