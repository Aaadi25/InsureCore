// Claim state machine (mirrored by the enforce_claim_transition trigger in 004_insurance.sql)
export const CLAIM_STATUSES = ['submitted', 'incomplete', 'under_review', 'approved', 'rejected', 'appealed', 'settled', 'withdrawn'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];
const NEXT: Record<ClaimStatus, ClaimStatus[]> = {
  submitted: ['under_review', 'incomplete', 'withdrawn'],
  incomplete: ['submitted', 'withdrawn'],
  under_review: ['approved', 'rejected', 'incomplete'],
  rejected: ['appealed'],
  appealed: ['approved', 'rejected'],
  approved: ['settled'],
  settled: [], withdrawn: [],
};
export const canTransition = (from: ClaimStatus, to: ClaimStatus) => NEXT[from].includes(to);
