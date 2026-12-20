import { z } from 'zod';
// Client-side validation mirrors the server schemas for fast feedback. The server re-validates everything.
export const loginSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), password: z.string().min(1, 'Password is required') });
export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120), orgName: z.string().trim().min(2, 'Organization name is required').max(120),
  email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), password: z.string().min(10, 'Use at least 10 characters').max(200),
});
const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount like 2500 or 2500.50');
export const inviteSchema = z.object({ email: z.string().trim().min(1, 'Email is required').email('Enter a valid email'), role: z.enum(['agent', 'underwriter', 'claims_officer', 'finance_officer', 'policyholder']) });
export const insuredSchema = z.object({ fullName: z.string().trim().min(1, 'Name is required').max(160), email: z.string().trim().email('Enter a valid email'), dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'), nationalId: z.string().regex(/^\d{9,12}$/, '9-12 digits (synthetic only)') });
export const quoteSchema = z.object({ insuredId: z.string().uuid('Choose an insured person'), productId: z.string().uuid('Choose a product'), sumInsured: money, termMonths: z.enum(['6', '12']) });
export const claimSchema = z.object({ policyId: z.string().uuid('Choose a policy'), coverageCode: z.string().min(1, 'Choose a coverage'), cause: z.string().regex(/^[a-z_]{2,40}$/, 'Use lowercase words with underscores, e.g. collision'), incidentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose the incident date'), amountClaimed: money, description: z.string().max(5000).optional() });
export const decisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), reason: z.string().trim().min(3, 'Give a reason (3+ characters)').max(2000), amount: money.optional() });
export const assessSchema = z.object({ recommendation: z.enum(['approve', 'reject']), assessedAmount: money, notes: z.string().max(4000).optional() });
export const appealSchema = z.object({ reason: z.string().trim().min(10, 'Explain the appeal (10+ characters)').max(2000) });
export const nameSchema = z.object({ name: z.string().trim().min(1, 'Name is required').max(120) });
