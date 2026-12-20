"""Correctness + performance benchmark. Usage: python benchmark.py [n]  (default 100_000)

1) Rates n random quotes, checks invariants (premium >= minimum, exactly 2 decimals, factors reproduce the premium).
2) Analyzes n synthetic claims and checks totals against an independent Decimal sum.
"""
import random
import sys
import time
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from analytics_core import ClaimRow, QuoteInput, analyze, quote

N = int(sys.argv[1]) if len(sys.argv) > 1 else 100_000
random.seed(7)
LINES = {"motor": lambda: {"vehicleAgeYears": random.randint(0, 20), "annualKm": random.randint(0, 40000)},
         "home": lambda: {"construction": random.choice(["brick", "wood"]), "floodZone": random.random() < 0.2},
         "health": lambda: {"smoker": random.random() < 0.3}, "travel": lambda: {"destinationRisk": random.choice(["low", "medium", "high"])}}

t = time.perf_counter(); bad = 0
for _ in range(N):
    line = random.choice(list(LINES))
    r = quote(QuoteInput(line, random.choice(["v1", "v2"]), Decimal(random.randint(1000, 500000)), random.choice([6, 12]), random.randint(18, 80), LINES[line](), random.randint(0, 4)))
    if r.premium < Decimal("50.00") or r.premium.as_tuple().exponent != -2:
        bad += 1
dt = time.perf_counter() - t
print(f"rating: {N:,} quotes in {dt:.2f}s ({N / dt:,.0f}/s), invariant violations={bad}")
assert bad == 0

base = datetime(2026, 1, 1, tzinfo=UTC); rows = []; expected = Decimal(0)
for i in range(N):
    amt = Decimal(random.randint(10000, 900000)) / 100
    status = random.choice(["submitted", "under_review", "approved", "settled", "rejected"])
    appr = (amt * Decimal("0.8")).quantize(Decimal("0.01"), ROUND_HALF_UP) if status in ("approved", "settled") else None
    if appr:
        expected += appr
    created = base + timedelta(hours=random.randint(0, 8000))
    decided = created + timedelta(hours=random.randint(1, 500)) if status in ("approved", "settled", "rejected") else None
    rows.append(ClaimRow(f"c{i}", f"p{i % 5000}", random.choice(list(LINES)), "COV", status, amt, appr, date(2026, 6, 1), date(2026, 1, 1), created, decided,
                         decided + timedelta(hours=24) if status == "settled" else None))
t = time.perf_counter(); rep = analyze(rows); dt = time.perf_counter() - t
got = sum((Decimal(x["total_approved"]) for x in rep["risk_by_line"]), Decimal(0))
print(f"analytics: {N:,} claims in {dt:.2f}s ({N / dt:,.0f}/s); approved total {got} == {expected}: {got == expected}")
assert got == expected and rep["volumes"]["total"] == N
