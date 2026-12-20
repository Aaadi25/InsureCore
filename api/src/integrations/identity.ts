import { createHash } from 'node:crypto';
/** MOCK identity-verification provider (KYC). No real identity data is sent anywhere. National IDs ending in 0000 fail. */
export interface IdentityVerifier { readonly kind: 'mock-kyc'; verify(p: { fullName: string; dateOfBirth: string; nationalIdLast4: string }): Promise<{ status: 'verified' | 'failed'; ref: string }> }
let current: IdentityVerifier = {
  kind: 'mock-kyc',
  async verify(p) { return { status: p.nationalIdLast4 === '0000' ? 'failed' : 'verified', ref: `mockkyc_${createHash('sha256').update(p.fullName + p.dateOfBirth).digest('hex').slice(0, 16)}` }; },
};
export const getIdentity = () => current;
export const setIdentity = (v: IdentityVerifier) => { current = v; };
