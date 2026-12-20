import { errorMessage } from './api';

const REASON_TEXT: Record<string, string> = {
  POLICY_CANCELLED: 'the policy is cancelled', BEFORE_EFFECTIVE_DATE: 'the incident is before the policy start date', AFTER_EXPIRY: 'the incident is after the policy expired',
  FUTURE_INCIDENT: 'the incident date is in the future', LATE_REPORTING: 'it was reported more than 90 days after the incident', COVERAGE_NOT_ON_POLICY: 'this coverage is not on the policy',
  EXCLUDED_CAUSE: 'the cause is excluded by the policy', BELOW_DEDUCTIBLE: 'the amount is below the deductible',
};
/** Turns an eligibility rejection from the API into plain words. */
export function explainError(e: unknown): string {
  const d = (e as { details?: { reasons?: string[] } })?.details;
  if (d?.reasons?.length) return `Not eligible: ${d.reasons.map((r) => REASON_TEXT[r] ?? r).join('; ')}.`;
  return errorMessage(e);
}

