"""Claim eligibility + payout rules (v1). Mirrors api/src/domain/eligibility.ts; both are checked against rules/golden_claims.json."""
from __future__ import annotations

from datetime import date
from decimal import Decimal

REPORTING_WINDOW_DAYS = 90
CENT = Decimal("0.01")


def check_eligibility(x: dict) -> dict:
    """Effective dates: covered when effectiveFrom <= incident < effectiveTo (effectiveTo is the first uncovered day)."""
    reasons: list[str] = []
    inc, rep = date.fromisoformat(x["incidentDate"]), date.fromisoformat(x["reportedDate"])
    start, end = date.fromisoformat(x["effectiveFrom"]), date.fromisoformat(x["effectiveTo"])
    if x["policyStatus"] == "cancelled":
        reasons.append("POLICY_CANCELLED")
    if inc < start:
        reasons.append("BEFORE_EFFECTIVE_DATE")
    if inc >= end:
        reasons.append("AFTER_EXPIRY")
    if inc > rep:
        reasons.append("FUTURE_INCIDENT")
    elif (rep - inc).days > REPORTING_WINDOW_DAYS:
        reasons.append("LATE_REPORTING")
    cov = x.get("coverage")
    if not cov:
        reasons.append("COVERAGE_NOT_ON_POLICY")
    else:
        if x["cause"] in cov["exclusions"]:
            reasons.append("EXCLUDED_CAUSE")
        if Decimal(x["amountClaimed"]) <= Decimal(cov["deductible"]):
            reasons.append("BELOW_DEDUCTIBLE")
    return {"eligible": not reasons, "reasons": reasons}


def max_payout(assessed: str, deductible: str, limit: str, already_paid: str) -> str:
    v = min(Decimal(assessed) - Decimal(deductible), Decimal(limit) - Decimal(already_paid))
    return str(max(Decimal(0), v).quantize(CENT))
