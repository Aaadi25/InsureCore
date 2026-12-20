"""Assessment 06: claim volumes, processing time, anomaly indicators, risk report (advisory only)."""
from datetime import UTC, date, datetime
from decimal import Decimal

from analytics_core import ClaimRow, analyze


def row(i, status="submitted", amount="1000", line="motor", policy="p1", created=datetime(2026, 11, 1, tzinfo=UTC), decided=None, settled=None, approved=None, incident=date(2026, 10, 1), start=date(2026, 1, 1)):
    return ClaimRow(f"c{i}", policy, line, "COLLISION", status, Decimal(amount), Decimal(approved) if approved else None, incident, start, created, decided, settled)


def test_volumes_and_processing_times():
    rows = [row(1, "settled", decided=datetime(2026, 11, 3, tzinfo=UTC), settled=datetime(2026, 11, 4, tzinfo=UTC), approved="800", policy="p1"),
            row(2, "rejected", decided=datetime(2026, 11, 11, tzinfo=UTC), policy="p2"),
            row(3, "under_review", created=datetime(2026, 12, 1, tzinfo=UTC), policy="p3")]
    r = analyze(rows)
    assert r["volumes"] == {"total": 3, "by_month": {"2026-11": 2, "2026-12": 1}, "by_status": {"settled": 1, "rejected": 1, "under_review": 1}, "by_line": {"motor": 3}}
    assert r["processing"]["median_days_to_decision"] == 6.0 and r["processing"]["median_days_decision_to_settlement"] == 1.0
    assert r["processing"]["open_claims"] == 1


def test_anomaly_indicators_are_explainable():
    rows = [row(i, amount="1000", policy=f"p{i}") for i in range(5)]
    rows.append(row(9, amount="10000", policy="px", incident=date(2026, 1, 10)))  # early, >3x median, large round
    rows += [row(20 + i, policy="rep", amount="1200") for i in range(3)]               # repeat policy
    r = analyze(rows)
    top = r["anomalies"][0]
    assert top["claim_id"] == "c9" and set(top["indicators"]) == {"early_claim_within_30_days_of_start", "amount_over_3x_line_median", "large_round_amount"}
    assert any("policy_with_3_or_more_claims" in a["indicators"] for a in r["anomalies"])
    assert "human review" in r["advisory"]


def test_risk_by_line_uses_decimal_and_handles_no_decisions():
    rows = [row(1, "approved", approved="700.10", line="home"), row(2, "settled", approved="299.95", line="home"), row(3, "rejected", line="home"), row(4, line="travel")]
    risk = {x["line"]: x for x in analyze(rows)["risk_by_line"]}
    assert risk["home"]["total_approved"] == "1000.05" and risk["home"]["approval_rate"] == 0.667 and risk["home"]["avg_severity"] == "500.03"
    assert risk["travel"]["approval_rate"] is None


def test_empty_input():
    r = analyze([])
    assert r["volumes"]["total"] == 0 and r["anomalies"] == [] and r["processing"]["median_days_to_decision"] is None
