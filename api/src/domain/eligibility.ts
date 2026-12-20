// Claim eligibility + payout rules (rule version v1). Pure functions; the same golden cases (rules/golden_claims.json) are
// checked by the Python engine tests, so both services agree. Money is handled in integer cents (no floating point).
export const RULE_VERSION = 'v1';
export const REPORTING_WINDOW_DAYS = 90;
export const APPEAL_WINDOW_DAYS = 30;

export interface EligibilityInput {
  policyStatus: string; effectiveFrom: string; effectiveTo: string; incidentDate: string; reportedDate: string;
  coverage: { code: string; limit: string; deductible: string; exclusions: string[] } | null; cause: string; amountClaimed: string;
}
export type Reason = 'POLICY_CANCELLED' | 'BEFORE_EFFECTIVE_DATE' | 'AFTER_EXPIRY' | 'FUTURE_INCIDENT' | 'LATE_REPORTING' | 'COVERAGE_NOT_ON_POLICY' | 'EXCLUDED_CAUSE' | 'BELOW_DEDUCTIBLE';
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
export const toCents = (v: string | number) => {
  const s = String(v); if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new Error(`invalid money ${s}`);
  const [i, f = ''] = s.replace('-', '').split('.'); const c = Number(i) * 100 + Number((f + '00').slice(0, 2)); return s.startsWith('-') ? -c : c;
};
export const fromCents = (c: number) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;

/** Effective dates are inclusive: covered when effectiveFrom <= incident < effectiveTo (effectiveTo is the first uncovered day). */
export function checkEligibility(x: EligibilityInput): { eligible: boolean; reasons: Reason[] } {
  const r: Reason[] = [];
  if (x.policyStatus === 'cancelled') r.push('POLICY_CANCELLED');
  if (x.incidentDate < x.effectiveFrom) r.push('BEFORE_EFFECTIVE_DATE');
  if (x.incidentDate >= x.effectiveTo) r.push('AFTER_EXPIRY');
  if (x.incidentDate > x.reportedDate) r.push('FUTURE_INCIDENT');
  else if (days(x.incidentDate, x.reportedDate) > REPORTING_WINDOW_DAYS) r.push('LATE_REPORTING');
  if (!x.coverage) r.push('COVERAGE_NOT_ON_POLICY');
  else {
    if (x.coverage.exclusions.includes(x.cause)) r.push('EXCLUDED_CAUSE');
    if (toCents(x.amountClaimed) <= toCents(x.coverage.deductible)) r.push('BELOW_DEDUCTIBLE');
  }
  return { eligible: r.length === 0, reasons: r };
}

/** Maximum payable = min(assessed - deductible, limit - already paid on this coverage), never negative. */
export function maxPayout(p: { assessed: string; deductible: string; limit: string; alreadyPaid: string }) {
  const c = Math.min(toCents(p.assessed) - toCents(p.deductible), toCents(p.limit) - toCents(p.alreadyPaid));
  return fromCents(Math.max(0, c));
}
