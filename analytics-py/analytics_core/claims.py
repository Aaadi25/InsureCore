"""Claims analytics over synthetic data: volumes, processing time, anomaly indicators, risk report.

ADVISORY ONLY: indicators flag claims for HUMAN review. Nothing here approves, rejects, prices or underwrites anything.
"""
from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

CENT = Decimal("0.01")


@dataclass(frozen=True, slots=True)
class ClaimRow:
    claim_id: str
    policy_id: str
    line: str
    coverage: str
    status: str
    amount_claimed: Decimal
    approved_amount: Decimal | None
    incident_date: date
    policy_start: date
    created_at: datetime
    decided_at: datetime | None = None
    settled_at: datetime | None = None


def _days(a: datetime, b: datetime) -> float:
    return round((b - a).total_seconds() / 86400, 2)


def _pct(values: list[float], p: float) -> float | None:
    if not values:
        return None
    s = sorted(values)
    k = max(0, min(len(s) - 1, round(p * (len(s) - 1))))
    return s[k]


def analyze(rows: list[ClaimRow]) -> dict:
    by_month: Counter[str] = Counter(r.created_at.strftime("%Y-%m") for r in rows)
    by_status: Counter[str] = Counter(r.status for r in rows)
    by_line: Counter[str] = Counter(r.line for r in rows)

    to_decision = [_days(r.created_at, r.decided_at) for r in rows if r.decided_at]
    to_settle = [_days(r.decided_at, r.settled_at) for r in rows if r.decided_at and r.settled_at]
    processing = {
        "decided_count": len(to_decision),
        "median_days_to_decision": statistics.median(to_decision) if to_decision else None,
        "p90_days_to_decision": _pct(to_decision, 0.9),
        "median_days_decision_to_settlement": statistics.median(to_settle) if to_settle else None,
        "open_claims": sum(by_status[s] for s in ("submitted", "incomplete", "under_review", "appealed")),
    }

    # anomaly indicators (explainable, rule-based)
    per_line: dict[str, list[Decimal]] = defaultdict(list)
    per_policy: Counter[str] = Counter()
    for r in rows:
        per_line[r.line].append(r.amount_claimed)
        per_policy[r.policy_id] += 1
    medians = {k: statistics.median(v) for k, v in per_line.items()}
    anomalies = []
    for r in rows:
        ind = []
        if (r.incident_date - r.policy_start).days <= 30:
            ind.append("early_claim_within_30_days_of_start")
        if len(per_line[r.line]) >= 5 and r.amount_claimed > medians[r.line] * 3:
            ind.append("amount_over_3x_line_median")
        if per_policy[r.policy_id] >= 3:
            ind.append("policy_with_3_or_more_claims")
        if r.amount_claimed >= 5000 and r.amount_claimed % 1000 == 0:
            ind.append("large_round_amount")
        if ind:
            anomalies.append({"claim_id": r.claim_id, "indicators": ind, "score": len(ind)})
    anomalies.sort(key=lambda a: (-a["score"], a["claim_id"]))

    risk = []
    for line, amounts in sorted(per_line.items()):
        lr = [r for r in rows if r.line == line]
        decided = [r for r in lr if r.status in ("approved", "settled", "rejected")]
        approved = [r for r in lr if r.status in ("approved", "settled")]
        total_claimed = sum(amounts, Decimal(0))
        total_approved = sum((r.approved_amount or Decimal(0) for r in approved), Decimal(0))
        risk.append({
            "line": line, "claims": len(lr), "total_claimed": str(total_claimed.quantize(CENT)), "total_approved": str(total_approved.quantize(CENT)),
            "approval_rate": round(len(approved) / len(decided), 3) if decided else None,
            "avg_severity": str((total_approved / len(approved)).quantize(CENT, ROUND_HALF_UP)) if approved else None,
        })
    return {
        "advisory": "Indicators are for human review only; no automated underwriting or claim decisions are made.",
        "volumes": {"total": len(rows), "by_month": dict(sorted(by_month.items())), "by_status": dict(by_status), "by_line": dict(by_line)},
        "processing": processing, "anomalies": anomalies[:50], "anomaly_count": len(anomalies), "risk_by_line": risk,
    }
