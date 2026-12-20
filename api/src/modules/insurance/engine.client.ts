import { callAnalytics } from '../analytics/analytics.client';

/** The Python service owns rating (premium + underwriting referral rules, Decimal, versioned). Express never computes premiums. */
export interface EngineQuote { premium: string; rule_version: string; decision: 'quoted' | 'referred' | 'declined'; reasons: string[]; breakdown: Record<string, string> }
export async function rateQuote(input: { line: string; rule_version: string; sum_insured: string; term_months: number; age: number; risk: Record<string, unknown>; claims_history: number }, requestId: string) {
  return (await callAnalytics('/v1/engine/quote', input, requestId)) as EngineQuote;
}
