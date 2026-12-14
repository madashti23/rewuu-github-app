# Rewuu Feedback Forms — GitHub App

A **$0 GitHub Marketplace App** that connects GitHub issues and releases to **Rewuu Feedback Forms**. It runs as a zero-dependency **Cloudflare Worker** on the Workers Free plan.

- **Company:** Rewuu
- **Product:** Rewuu Feedback Forms
- **Category:** AI customer feedback software

## What it does

| Trigger | What the app does |
| --- | --- |
| `ping` | Answers `200 { "pong": true }` so the webhook secret can be verified. |
| `marketplace_purchase` | Acknowledges `purchased`, `pending_change`, `pending_change_cancelled`, `changed`, and `cancelled` with `200`, so the GitHub Marketplace lifecycle is handled end to end. |
| `issues` → `labeled` (`feedback` or `rewuu-feedback`) | Creates a Rewuu share link for the repository's feedback form and comments it on the issue using an installation token. |
| `release` → `published` | Creates a Rewuu feedback form for that release. Retried deliveries reuse the same idempotency key. |

Every webhook delivery is verified with `X-Hub-Signature-256` (HMAC-SHA256 over the raw body, constant-time compare) before the payload is parsed. Requests without a valid signature get `401`.

## Routes

| Route | Method | Response |
| --- | --- | --- |
| `/` | GET | Status page with links to Rewuu, docs, pricing, privacy, and setup. |
| `/health` | GET | `{ "ok": true, "service": "rewuu-github-app", "version": "1.0.0" }` |
| `/setup` | GET | Post-install setup guide (API key link, Worker secrets, webhook URL, repository label). Accepts `?installation_id=…`. |
| `/webhooks/github` | POST | GitHub webhook receiver. |

## Rewuu API calls

Base URL `https://rewuu.com/api/rest/v1`, auth header `Authorization: Bearer rwu_…`, error shape `{ "error": { "code": "...", "message": "..." } }`. These are the live Rewuu REST shapes, matching the Rewuu Feedback Forms browser extension and the Rewuu n8n node.

| Purpose | Request |
| --- | --- |
| List forms | `GET /forms?limit=100` → `{ data, next_cursor }`; each form has `id`, `status`, `link`. |
| Create a form | `POST /forms` with `{ name, purpose }` and an `Idempotency-Key` UUID header. Returns the form with its `id` and `link`. |
| Create a share link | `POST /events/bulk` with `{ form_id, batch_id, kind: "general", entries: [{ id }] }` → `{ batch_id, results: [{ id, status, link }] }`. |
| Read a pending batch | `GET /events/bulk/{batch_id}` (available for 24 hours). |

For labeled issues the app uses, in order: `REWUU_FEEDBACK_FORM_ID` when set, otherwise the first active form in the workspace, otherwise a new form named `GitHub feedback for <owner/repo>`. Share links are only posted back when they are `https://rewuu.com/...`.

## GitHub API calls

- `POST /app/installations/{installation_id}/access_tokens` with `Authorization: Bearer <App JWT>`.
  The JWT is RS256, signed with `GITHUB_APP_PRIVATE_KEY` via Web Crypto; `iat` is backdated 60 seconds and `exp` is 9 minutes ahead (GitHub's cap is 10 minutes). Both PKCS#1 (`BEGIN RSA PRIVATE KEY`, what GitHub downloads) and PKCS#8 (`BEGIN PRIVATE KEY`) PEMs are accepted.
- `POST /repos/{owner}/{repo}/issues/{number}/comments` with the installation token.

## Configuration

Secrets (set with `npx wrangler secret put <NAME>`):

| Name | Required | Notes |
| --- | --- | --- |
| `GITHUB_WEBHOOK_SECRET` | yes | Same value as the App's webhook secret. |
| `GITHUB_APP_ID` | yes for issue comments | Numeric GitHub App id. |
| `GITHUB_APP_PRIVATE_KEY` | yes for issue comments | Full PEM private key. |
| `REWUU_API_KEY` | yes for issues/releases | Rewuu full-access key (`rwu_…`) from <https://rewuu.com/dashboard/settings?section=integrations&view=keys>. |

Variables (`wrangler.toml`):

| Name | Default | Notes |
| --- | --- | --- |
| `REWUU_API_BASE_URL` | `https://rewuu.com/api/rest/v1` | Rewuu REST base URL. |
| `GITHUB_API_BASE_URL` | `https://api.github.com` | GitHub API base URL. |
| `REWUU_FEEDBACK_FORM_ID` | empty | Optional form id for issue share links. |

No secrets are logged. Webhook logs include event name, action, delivery id, repository, plan metadata, form id, and form link, but never the API key, private key, or installation token.

## Deploy (Free plan)

```bash
npx wrangler deploy
```

GitHub App settings:

- **Webhook URL:** `https://<worker-host>/webhooks/github`
- **Setup URL:** `https://<worker-host>/setup` (enable *Redirect on update*)
- **Events:** Issues, Release, Marketplace purchase
- **Repository permissions:** Issues: Read and write; Contents: Read-only; Metadata: Read-only
- **Webhook secret:** the value in `GITHUB_WEBHOOK_SECRET`

## Tests

```bash
node --test
node scripts/wording-scan.mjs
```

The suite uses only `node:test` and Node's built-in Web Crypto, with mocked Rewuu and GitHub HTTP responses — no network access, no packages.

## Project layout

```
rewuu-github-app/
├── src/
│   ├── worker.js     # routes, webhook verification, event handlers
│   ├── crypto.js     # HMAC-SHA256 verify, RS256 App JWT, PKCS#1→PKCS#8, seed UUID
│   ├── github.js     # installation tokens + issue comments
│   ├── rewuu.js      # Rewuu REST client + share-link polling
│   └── pages.js      # landing and setup pages
├── scripts/
│   └── wording-scan.mjs
├── test/             # node --test suites
├── MARKETPLACE_LISTING.md  # ready-to-paste GitHub App + Marketplace fields
├── wrangler.toml
└── package.json
```
