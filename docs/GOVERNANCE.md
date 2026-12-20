# Git change governance (Assessment 10)

This page covers reviewed rule changes, protected branches, migration review, issue traceability and release tags.

## What is in the repository

| Control | File |
|---|---|
| Code owners for rating/eligibility rules, the claims money path, migrations, CI and infrastructure | `.github/CODEOWNERS` |
| PR template with rule-change, migration and capstone checklists, plus `Closes #issue` | `.github/pull_request_template.md` |
| Issue templates (bug, feature) | `.github/ISSUE_TEMPLATE/` |
| Blocking CI on every PR (calculation tests, API tests, web, Docker builds) | `.github/workflows/ci.yml` |
| Image build + publish on `main` | `.github/workflows/publish.yml` |
| Staging deploy, then **approval-gated** production release using the `production` environment | `.github/workflows/deploy.yml` |

## One-time GitHub settings (you do these in the browser after the first push)

1. **Settings → Branches → Add branch ruleset** for `main`:
   - Require a pull request before merging, with **1 approval**
   - **Require review from Code Owners**
   - Dismiss stale approvals when new commits are pushed
   - Require status checks to pass: `api`, `web`, `analytics`, `docker-build`
   - Block force pushes and deletions
2. **Settings → Environments → New environment `production`** → add yourself as a *Required reviewer*. Production deploys then wait for a click.
3. Replace `@your-github-user` in `.github/CODEOWNERS` with your handle.

## Rules for changing rating or eligibility rules

1. Open an issue that describes the business reason (for example "motor loss ratio above target").
2. On a branch, **add a new rule version** (for example `v3` in `rating.py`). Never edit a released version, because issued quotes and policies refer to it by name.
3. Add or extend golden cases. Python and TypeScript must both pass the shared `rules/golden_claims.json`.
4. Update `docs/BUSINESS_RULES.md`.
5. Open a PR with `Closes #N`. CODEOWNERS review is required, and CI must be green.
6. Switch products to the new version with a reviewed change. Existing policies keep the version they were priced with.

The current example of this flow is `v2`, which raises the motor base rate from 25.00 to 27.00 and leaves `v1` untouched (test: `test_rule_versions_are_explicit_and_independent`).

## Migration review

- Migrations are plain SQL files numbered in order (`api/migrations/NNN_name.sql`). They are applied once and recorded in `schema_migrations` by `npm run migrate`.
- Never edit a migration that has been released. Add a new one.
- The PR template asks for a rollback plan, a check on money-path constraints, and the regenerated ER diagram.
- CI runs `npm run migrate` against a fresh Postgres 16 before the tests.

## Branches, commits and issue traceability

- Branch names: `feat/<issue>-short-name`, `fix/<issue>-short-name`, `rule/<issue>-v3-motor`.
- Commit messages: Conventional Commits (`feat(claims): …`, `fix(rating): …`, `chore(ci): …`), ending with `Refs #N` or `Closes #N`.
- Squash-merge PRs so `main` history reads one change per issue.

## Release tags and rollback

```bash
git checkout main && git pull
git tag -a v1.0.0 -m "InsureCore 1.0.0: capstone + 15 assessments"
git push origin v1.0.0
```
- Semantic versioning. Rule-version changes are at least a minor release, noted in the tag message.
- Images are tagged with the commit SHA (`publish.yml`). Rollback = run **Deploy** manually with the previous SHA (`workflow_dispatch` → `image_tag`). The deploy action also rolls back automatically if `/ready` fails.
- On Render (the demo hosting), rollback is **Events → Rollback** on the service.
