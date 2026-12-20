"""FastAPI contract tests (HTTPX TestClient): auth, validation, safe errors, engine + analytics endpoints."""
import pytest
from fastapi.testclient import TestClient

TOKEN = "test-token-0123456789abcdef"
H = {"X-Service-Token": TOKEN}
QUOTE = {"line": "motor", "rule_version": "v1", "sum_insured": "20000", "term_months": 12, "age": 41, "risk": {"vehicleAgeYears": 3, "annualKm": 12000}}


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("ANALYTICS_SERVICE_TOKEN", TOKEN)


@pytest.fixture
def client():
    from service.main import app
    return TestClient(app, raise_server_exceptions=False)


def test_health_and_ready(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/ready").json() == {"status": "ready"}


def test_ready_fails_without_token(client, monkeypatch):
    monkeypatch.delenv("ANALYTICS_SERVICE_TOKEN")
    assert client.get("/ready").status_code == 503


def test_quote_endpoint(client):
    r = client.post("/v1/engine/quote", json=QUOTE, headers={**H, "x-request-id": "req-12345678"})
    assert r.status_code == 200 and r.json()["premium"] == "500.00" and r.json()["decision"] == "quoted"
    assert r.headers["x-request-id"] == "req-12345678"


def test_quote_requires_token(client):
    assert client.post("/v1/engine/quote", json=QUOTE).status_code == 401
    assert client.post("/v1/engine/quote", json=QUOTE, headers={"X-Service-Token": "wrong-token-000000000"}).status_code == 401


@pytest.mark.parametrize("bad", [{"risk": {"smoker": True}}, {"sum_insured": "-1"}, {"term_months": 7}, {"sum_insured": "1.234"}, {"extra": 1}, {"rule_version": "v9"}])
def test_quote_validation_errors_are_safe(client, bad):
    r = client.post("/v1/engine/quote", json={**QUOTE, **bad}, headers=H)
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "Traceback" not in r.text


def test_eligibility_endpoint(client):
    body = {"policyStatus": "active", "effectiveFrom": "2026-01-01", "effectiveTo": "2027-01-01", "incidentDate": "2027-01-01", "reportedDate": "2027-01-02",
            "cause": "collision", "amountClaimed": "900.00", "coverage": {"code": "COLLISION", "limit": "10000", "deductible": "500", "exclusions": []}}
    assert client.post("/v1/engine/eligibility", json=body, headers=H).json() == {"eligible": False, "reasons": ["AFTER_EXPIRY"]}


def test_claims_analytics_endpoint_and_validation(client):
    c = {"claim_id": "c1", "policy_id": "p1", "line": "motor", "coverage": "COLLISION", "status": "settled", "amount_claimed": "1000.00", "approved_amount": "500.00",
         "incident_date": "2026-10-01", "policy_start": "2026-01-01", "created_at": "2026-11-01T00:00:00Z", "decided_at": "2026-11-02T00:00:00Z", "settled_at": "2026-11-03T00:00:00Z"}
    r = client.post("/v1/analytics/claims", json={"claims": [c]}, headers=H)
    assert r.status_code == 200 and r.json()["volumes"]["total"] == 1 and r.json()["risk_by_line"][0]["total_approved"] == "500.00"
    bad = {**c, "decided_at": "2026-10-01T00:00:00Z"}
    assert client.post("/v1/analytics/claims", json={"claims": [bad]}, headers=H).status_code == 422
    assert client.post("/v1/analytics/claims", json={"claims": [{**c, "status": "paid"}]}, headers=H).status_code == 422


def test_unknown_route_and_metrics(client):
    assert client.get("/nope").status_code == 404
    assert client.get("/metrics").json()["requests"] >= 1
