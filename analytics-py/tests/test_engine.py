"""Assessment 05: premium, deductible/coverage (payout), date eligibility with Decimal and explicit rule versions."""
import json
from decimal import Decimal
from pathlib import Path

import pytest

from analytics_core import RULES, QuoteInput, RatingError, check_eligibility, max_payout, quote

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "rules" / "golden_claims.json").read_text())
EXAMPLES = json.loads((Path(__file__).resolve().parents[1] / "sample_data" / "quote_examples.json").read_text())


def q(**kw):
    base = {"line": "motor", "rule_version": "v1", "sum_insured": Decimal(20000), "term_months": 12, "age": 41, "risk": {"vehicleAgeYears": 3, "annualKm": 12000}, "claims_history": 0}
    base.update(kw)
    return quote(QuoteInput(**base))


def test_base_motor_premium_hand_computed():
    r = q()  # 20000/1000 * 25.00 = 500.00
    assert r.premium == Decimal("500.00") and r.decision == "quoted" and r.rule_version == "v1"
    assert isinstance(r.premium, Decimal)


def test_factors_multiply_in_decimal_and_round_half_up():
    # 8000/1000*25 = 200 * 1.40 (age 22) * 1.15 (old car) * 1.10 (high km) * 1.10 (1 claim) = 389.62
    r = q(sum_insured=Decimal(8000), age=22, risk={"vehicleAgeYears": 12, "annualKm": 25000}, claims_history=1)
    assert r.premium == Decimal("389.62")
    assert r.breakdown == {"base": "200.00", "age_band": "1.40", "old_vehicle": "1.15", "high_mileage": "1.10", "claims_history": "1.10", "term_12m": "1.00"}


def test_rule_versions_are_explicit_and_independent():
    assert q(rule_version="v2").premium == Decimal("540.00")
    assert q(rule_version="v1").premium == Decimal("500.00")  # v1 unchanged by v2
    assert set(RULES) == {"v1", "v2"}


def test_short_term_and_minimum_premium():
    assert q(term_months=6).premium == Decimal("275.00")
    assert quote(QuoteInput("travel", "v1", Decimal(1000), 6, 30, {"destinationRisk": "low"})).premium == Decimal("50.00")


@pytest.mark.parametrize("age,decision", [(17, "declined"), (18, "quoted"), (75, "quoted"), (76, "referred")])
def test_age_boundaries(age, decision):
    assert q(age=age).decision == decision


def test_referrals_never_auto_decline():
    r = q(sum_insured=Decimal(2000001), claims_history=3)
    assert r.decision == "referred" and len(r.reasons) == 2 and r.premium > 0
    assert q(sum_insured=Decimal(2000000)).decision == "quoted"  # boundary: exactly the limit is automatic


def test_invalid_input_raises_safe_errors():
    with pytest.raises(RatingError, match="unknown rule version"):
        q(rule_version="v9")
    with pytest.raises(RatingError, match="term_months"):
        q(term_months=7)
    with pytest.raises(RatingError, match="positive"):
        q(sum_insured=Decimal(0))


@pytest.mark.parametrize("ex", EXAMPLES, ids=[e["name"] for e in EXAMPLES])
def test_sample_input_output_examples(ex):
    i = ex["input"]
    r = quote(QuoteInput(i["line"], i["rule_version"], Decimal(i["sum_insured"]), i["term_months"], i["age"], i["risk"], i["claims_history"]))
    assert r.as_dict() == ex["expected"]


@pytest.mark.parametrize("case", GOLDEN["eligibility"], ids=[c["name"] for c in GOLDEN["eligibility"]])
def test_golden_eligibility_matches_typescript(case):
    assert check_eligibility(case["input"]) == case["expected"]


@pytest.mark.parametrize("case", GOLDEN["payout"], ids=[c["name"] for c in GOLDEN["payout"]])
def test_golden_payout_matches_typescript(case):
    i = case["input"]
    assert max_payout(i["assessed"], i["deductible"], i["limit"], i["alreadyPaid"]) == case["expected"]
