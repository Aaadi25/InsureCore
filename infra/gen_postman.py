#!/usr/bin/env python3
"""Generates docs/postman/InsureCore.postman_collection.json from api/openapi.yaml.
Usage: python3 infra/gen_postman.py   (needs PyYAML: pip install pyyaml)"""
import json, pathlib, re, uuid
import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = yaml.safe_load((ROOT / "api/openapi.yaml").read_text())
C = spec.get("components", {})
VARS = {"orgId": "{{orgId}}", "id": "{{id}}", "docId": "{{docId}}", "teamId": "{{teamId}}", "userId": "{{userId}}", "runId": "{{runId}}"}

def resolve(s):
    while isinstance(s, dict) and "$ref" in s:
        _, _, kind, name = s["$ref"].split("/")
        s = C[kind][name]
    return s or {}

def sample(s, depth=0):
    s = resolve(s)
    if depth > 4: return None
    if "example" in s: return s["example"]
    if "enum" in s: return s["enum"][0]
    for k in ("oneOf", "anyOf"):
        if k in s: return sample(s[k][0], depth + 1)
    if "allOf" in s:
        out = {}
        for p in s["allOf"]: v = sample(p, depth + 1); out.update(v if isinstance(v, dict) else {})
        return out
    t = s.get("type")
    if t == "object" or "properties" in s:
        req = set(s.get("required", []))
        return {k: sample(v, depth + 1) for k, v in s.get("properties", {}).items() if k in req or not req}
    if t == "array": return [sample(s.get("items", {}), depth + 1)]
    if t == "integer": return s.get("minimum", 1)
    if t == "number": return 1
    if t == "boolean": return True
    fmt = s.get("format")
    return {"uuid": "00000000-0000-0000-0000-000000000000", "date": "2026-12-01", "email": "user@insurecore.test", "date-time": "2026-12-01T00:00:00Z"}.get(fmt, "string")

LOGIN_TEST = ["const j = pm.response.json();", "if (j.data && j.data.accessToken) { pm.collectionVariables.set('token', j.data.accessToken); }"]
ME_TEST = ["const j = pm.response.json();", "if (j.data && j.data.memberships && j.data.memberships[0]) { pm.collectionVariables.set('orgId', j.data.memberships[0].org_id); }"]

def item(path, method, op):
    url_path = re.sub(r"\{(\w+)\}", lambda m: VARS.get(m.group(1), "{{" + m.group(1) + "}}"), path)
    headers = []
    params = [resolve(p) for p in op.get("parameters", [])]
    for p in params:
        if p.get("in") == "header" and p.get("name", "").lower() == "idempotency-key":
            headers.append({"key": "Idempotency-Key", "value": "{{idemKey}}", "description": "Reuse the same value to safely retry; a replay returns the stored response."})
    query = [{"key": p["name"], "value": str(sample(p.get("schema", {})) or ""), "disabled": True} for p in params if p.get("in") == "query"]
    req = {"method": method.upper(), "header": headers, "url": {"raw": "{{baseUrl}}" + url_path, "host": ["{{baseUrl}}"], "path": [x for x in url_path.split("/") if x], "query": query}}
    body = op.get("requestBody", {}).get("content", {}).get("application/json")
    if body:
        ex = body.get("example") or sample(body.get("schema", {}))
        headers.append({"key": "Content-Type", "value": "application/json"})
        req["body"] = {"mode": "raw", "raw": json.dumps(ex, indent=2)}
    if path.endswith("/auth/login") or path.endswith("/auth/signup"):
        req["auth"] = {"type": "noauth"}
    it = {"name": op.get("summary") or f"{method.upper()} {path}", "request": req}
    if path.endswith("/auth/login"):
        it["event"] = [{"listen": "test", "script": {"exec": LOGIN_TEST, "type": "text/javascript"}}]
        req["body"] = {"mode": "raw", "raw": json.dumps({"email": "{{email}}", "password": "{{password}}"}, indent=2)}
    if path.endswith("/auth/me"):
        it["event"] = [{"listen": "test", "script": {"exec": ME_TEST, "type": "text/javascript"}}]
    return it

folders = {}
for path, ops in spec["paths"].items():
    for method, op in ops.items():
        if method not in ("get", "post", "put", "patch", "delete"): continue
        tag = (op.get("tags") or ["Other"])[0]
        folders.setdefault(tag, []).append(item(path, method, op))

capstone = {"name": "Capstone: no double approval / payment", "description": "Log in as finance@insurecore.test, set {{id}} to an APPROVED claim id, then run both requests. The second returns the same stored response with header idempotent-replayed: true; a different key returns 409 ALREADY_SETTLED or SETTLEMENT_IN_PROGRESS.", "item": [
    {"name": f"Settle approved claim (attempt {n})", "request": {"method": "POST", "header": [{"key": "Idempotency-Key", "value": "capstone-demo-key-1"}], "url": {"raw": "{{baseUrl}}/api/v1/orgs/{{orgId}}/claims/{{id}}/settlement", "host": ["{{baseUrl}}"], "path": ["api", "v1", "orgs", "{{orgId}}", "claims", "{{id}}", "settlement"]}}} for n in (1, 2)]}

coll = {
    "info": {"_postman_id": str(uuid.uuid5(uuid.NAMESPACE_URL, "insurecore")), "name": spec["info"]["title"], "description": "Generated from api/openapi.yaml by infra/gen_postman.py. Run 'Log in' then 'Current user' first: they store {{token}} and {{orgId}}. Demo data is synthetic.", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{token}}", "type": "string"}]},
    "variable": [{"key": k, "value": v} for k, v in {"baseUrl": "http://localhost:4000", "email": "admin@insurecore.test", "password": "Demo-Passw0rd-2026!", "token": "", "orgId": "", "id": "", "docId": "", "idemKey": "change-me-per-action"}.items()],
    "item": [capstone] + [{"name": k, "item": v} for k, v in folders.items()],
}
out = ROOT / "docs/postman/InsureCore.postman_collection.json"
out.write_text(json.dumps(coll, indent=2) + "\n")
print(f"wrote {out.relative_to(ROOT)}: {sum(len(v) for v in folders.values())} requests in {len(folders)} folders")
