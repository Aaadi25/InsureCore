from __future__ import annotations

import hmac
import logging
import time
import uuid
from datetime import UTC, datetime

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader

from analytics_core import ClaimRow, QuoteInput, RatingError, analyze, check_eligibility, quote

from .config import service_token
from .schemas import ClaimsAnalyticsRequest, EligibilityRequest, QuoteRequest, QuoteResponse

log = logging.getLogger("analytics")
app = FastAPI(title="InsureCore Engine & Analytics", version="1.0.0", docs_url="/docs", openapi_url="/openapi.json")
STARTED = time.time()
METRICS = {"requests": 0, "errors": 0}


service_key = APIKeyHeader(name="X-Service-Token", auto_error=False, description="Shared service-to-service token (ANALYTICS_SERVICE_TOKEN)")


def require_service_token(x_service_token: str | None = Depends(service_key)) -> None:
    # constant-time comparison; a missing/invalid token is always 401
    if not x_service_token or not hmac.compare_digest(x_service_token.encode(), service_token().encode()):
        raise HTTPException(status_code=401, detail="Invalid service credentials")


@app.middleware("http")
async def request_context(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    METRICS["requests"] += 1
    try:
        response = await call_next(request)
    except Exception:  # never leak internals
        METRICS["errors"] += 1
        log.exception("unhandled error request_id=%s", rid)
        response = JSONResponse(status_code=500, content={"error": {"code": "INTERNAL_ERROR", "message": "Something went wrong", "requestId": rid}})
    response.headers["x-request-id"] = rid
    return response


@app.exception_handler(HTTPException)
async def http_exc(request: Request, exc: HTTPException):
    code = {401: "UNAUTHENTICATED", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}.get(exc.status_code, "ERROR")
    return JSONResponse(status_code=exc.status_code, content={"error": {"code": code, "message": exc.detail, "requestId": request.headers.get("x-request-id")}})


@app.exception_handler(RequestValidationError)
async def validation_exc(request: Request, exc: RequestValidationError):
    details = [{"path": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]  # no input echo
    return JSONResponse(status_code=422, content={"error": {"code": "VALIDATION_ERROR", "message": "Invalid request", "details": details, "requestId": request.headers.get("x-request-id")}})


@app.post("/v1/engine/quote", response_model=QuoteResponse, dependencies=[Depends(require_service_token)])
def engine_quote(req: QuoteRequest):
    """Premium + referral decision (Decimal, versioned rules). Referred quotes need a human underwriter; nothing is auto-declined except age < 18."""
    try:
        return quote(QuoteInput(req.line, req.rule_version, req.sum_insured, req.term_months, req.age, req.risk, req.claims_history)).as_dict()
    except RatingError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None


@app.post("/v1/engine/eligibility", dependencies=[Depends(require_service_token)])
def engine_eligibility(req: EligibilityRequest):
    """Same rules as the transactional check in Express (shared golden cases). Useful for what-if checks and audits."""
    d = req.model_dump(mode="json")
    if d["coverage"]:
        d["coverage"]["deductible"] = str(req.coverage.deductible)
    d["amountClaimed"] = str(req.amountClaimed)
    return check_eligibility(d)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    try:
        service_token()
    except RuntimeError:
        return JSONResponse(status_code=503, content={"status": "not_ready", "reason": "service token not configured"})
    return {"status": "ready"}


@app.get("/metrics")
def metrics():
    return {"uptime_seconds": round(time.time() - STARTED), **METRICS}


def _utc(d: datetime | None) -> datetime | None:
    return None if d is None else (d if d.tzinfo else d.replace(tzinfo=UTC))


@app.post("/v1/analytics/claims", dependencies=[Depends(require_service_token)])
def claims_analytics(req: ClaimsAnalyticsRequest):
    """Volumes, processing time, anomaly indicators, risk by line. Advisory only: never makes underwriting or claim decisions."""
    rows = [ClaimRow(c.claim_id, c.policy_id, c.line, c.coverage, c.status, c.amount_claimed, c.approved_amount, c.incident_date, c.policy_start,
                     _utc(c.created_at), _utc(c.decided_at), _utc(c.settled_at)) for c in req.claims]
    return analyze(rows)
