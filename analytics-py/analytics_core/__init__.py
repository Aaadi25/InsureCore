"""InsureCore processing core: premium/eligibility engine (Decimal, versioned rules) and claims analytics (advisory)."""
from .claims import ClaimRow, analyze
from .eligibility import check_eligibility, max_payout
from .rating import RULES, QuoteInput, RatingError, quote

__all__ = ["RULES", "ClaimRow", "QuoteInput", "RatingError", "analyze", "check_eligibility", "max_payout", "quote"]
