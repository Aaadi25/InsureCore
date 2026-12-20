"""CLI: python -m analytics_core.cli sample_data/quote_examples.json  -> prints engine output for each example."""
from __future__ import annotations

import json
import sys
from decimal import Decimal

from .rating import QuoteInput, RatingError, quote


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if not args:
        print("usage: python -m analytics_core.cli <examples.json>", file=sys.stderr)
        return 2
    try:
        with open(args[0], encoding="utf-8") as fh:
            examples = json.load(fh)
        for ex in examples:
            i = ex["input"]
            r = quote(QuoteInput(i["line"], i["rule_version"], Decimal(i["sum_insured"]), i["term_months"], i["age"], i.get("risk", {}), i.get("claims_history", 0)))
            print(json.dumps({"name": ex["name"], **r.as_dict()}))
    except (OSError, ValueError, KeyError, RatingError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
