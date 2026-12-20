"""Premium + underwriting-referral engine. Decimal only (no floats), explicit rule versions.

Rule changes are reviewed changes: add a NEW version (never edit a released one), add golden tests, get CODEOWNERS approval.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")
D = Decimal


class RatingError(ValueError):
    """Invalid rating input. Message is safe to show to callers."""


_V1: dict = {
    "base_rate_per_1000": {"motor": D("25.00"), "home": D("1.80"), "health": D("35.00"), "travel": D("4.00")},
    "min_premium": D("50.00"),
    "max_sum_insured": D("2000000"),          # above => referred to an underwriter
    "age_bands": [(18, 24, D("1.40")), (25, 64, D("1.00")), (65, 75, D("1.25"))],  # >75 => referred, <18 => declined
    "claims_loading": D("0.10"),               # +10% per prior approved claim
    "claims_refer_at": 3,
    "term_factor": {12: D("1.00"), 6: D("0.55")},  # short-period loading
    "motor": {"old_vehicle_years": 10, "old_vehicle": D("1.15"), "high_km": 20000, "high_km_factor": D("1.10")},
    "home": {"wood": D("1.30"), "flood_zone": D("1.50")},
    "health": {"smoker": D("1.60")},
    "travel": {"low": D("1.00"), "medium": D("1.30"), "high": D("1.80")},
}
# v2: motor base rate raised after loss review (example of a versioned, reviewed rule change)
_V2 = {**_V1, "base_rate_per_1000": {**_V1["base_rate_per_1000"], "motor": D("27.00")}}
RULES: dict[str, dict] = {"v1": _V1, "v2": _V2}


@dataclass(frozen=True)
class QuoteInput:
    line: str
    rule_version: str
    sum_insured: Decimal
    term_months: int
    age: int
    risk: dict = field(default_factory=dict)
    claims_history: int = 0


@dataclass
class QuoteResult:
    premium: Decimal
    rule_version: str
    decision: str  # quoted | referred | declined
    reasons: list[str]
    breakdown: dict[str, str]

    def as_dict(self) -> dict:
        return {"premium": str(self.premium), "rule_version": self.rule_version, "decision": self.decision, "reasons": self.reasons, "breakdown": self.breakdown}


def _risk_factors(line: str, risk: dict, r: dict) -> list[tuple[str, Decimal]]:
    out: list[tuple[str, Decimal]] = []
    if line == "motor":
        if risk.get("vehicleAgeYears", 0) > r["motor"]["old_vehicle_years"]:
            out.append(("old_vehicle", r["motor"]["old_vehicle"]))
        if risk.get("annualKm", 0) > r["motor"]["high_km"]:
            out.append(("high_mileage", r["motor"]["high_km_factor"]))
    elif line == "home":
        if risk.get("construction") == "wood":
            out.append(("wood_construction", r["home"]["wood"]))
        if risk.get("floodZone"):
            out.append(("flood_zone", r["home"]["flood_zone"]))
    elif line == "health":
        if risk.get("smoker"):
            out.append(("smoker", r["health"]["smoker"]))
    elif line == "travel":
        out.append((f"destination_{risk.get('destinationRisk', 'low')}", r["travel"][risk.get("destinationRisk", "low")]))
    return out


def quote(q: QuoteInput) -> QuoteResult:
    if q.rule_version not in RULES:
        raise RatingError(f"unknown rule version {q.rule_version!r}")
    r = RULES[q.rule_version]
    if q.line not in r["base_rate_per_1000"]:
        raise RatingError(f"unknown product line {q.line!r}")
    if q.term_months not in r["term_factor"]:
        raise RatingError("term_months must be 6 or 12")
    if q.sum_insured <= 0:
        raise RatingError("sum_insured must be positive")

    reasons: list[str] = []
    if q.age < 18:
        return QuoteResult(D("0.01"), q.rule_version, "declined", ["applicant under 18"], {})
    band = next((f for lo, hi, f in r["age_bands"] if lo <= q.age <= hi), None)
    if band is None:
        reasons.append("age above 75 requires underwriting")
        band = D("1.25")
    if q.sum_insured > r["max_sum_insured"]:
        reasons.append("sum insured above automatic limit")
    if q.claims_history >= r["claims_refer_at"]:
        reasons.append("3 or more prior claims")

    base = (q.sum_insured / 1000 * r["base_rate_per_1000"][q.line])
    steps: list[tuple[str, Decimal]] = [("age_band", band), *_risk_factors(q.line, q.risk, r)]
    if q.claims_history:
        steps.append(("claims_history", 1 + r["claims_loading"] * q.claims_history))
    steps.append((f"term_{q.term_months}m", r["term_factor"][q.term_months]))
    premium = base
    breakdown = {"base": str(base.quantize(CENT, ROUND_HALF_UP))}
    for name, f in steps:
        premium *= f
        breakdown[name] = str(f)
    premium = max(premium, r["min_premium"]).quantize(CENT, ROUND_HALF_UP)
    return QuoteResult(premium, q.rule_version, "referred" if reasons else "quoted", reasons, breakdown)
