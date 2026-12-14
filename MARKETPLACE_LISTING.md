# GitHub Marketplace listing — Rewuu Feedback Forms

Ready-to-paste fields for the GitHub App and the **$0 GitHub Marketplace listing**.

- **Company:** Rewuu
- **Product:** Rewuu Feedback Forms
- **Category:** AI customer feedback software
- **Plan:** Free — $0/month

All public copy follows Rewuu's wording contract; `test/listing.test.mjs` and `scripts/wording-scan.mjs` enforce it.

---

## App basics

| Field | Value |
| --- | --- |
| GitHub App name | `Rewuu Feedback Forms` |
| Short description (tagline) | `Add a Rewuu feedback form link to labeled GitHub issues and create a form for every release.` |
| Homepage URL | `https://rewuu.com` |
| Privacy policy URL | `https://rewuu.com/privacy` |
| Support URL | `https://rewuu.com/docs` |
| Pricing URL | `https://rewuu.com/pricing` |
| Category | `AI customer feedback software` |
| Marketplace listing name | `Rewuu Feedback Forms` |
| Where can this app be installed? | Any account |
| Webhook URL | `https://rewuu-github-app.<your-subdomain>.workers.dev/webhooks/github` |
| Setup URL | `https://rewuu-github-app.<your-subdomain>.workers.dev/setup` |
| Redirect on update | Enabled |
| Callback URL | Not used (the app does not sign users in) |

Replace `<your-subdomain>` with the Workers subdomain shown after `npx wrangler deploy`. If GitHub assigns a different App slug than `rewuu-feedback-forms`, update the install links in `src/pages.js` and `MARKETPLACE_LISTING.md`.

## Ready-to-paste listing description

```markdown
**Rewuu Feedback Forms** connects your GitHub repository to Rewuu, so feedback from GitHub issues and release notes lands in one place.

### What it does

- **Label an issue, get a share link.** Add the `rewuu-feedback` or `feedback` label to an issue. The app creates a Rewuu feedback form share link and comments it on the issue, so the reporter can add detail in a structured form.
- **A feedback form for every release.** When you publish a release, the app creates a Rewuu feedback form named for that release, ready to share with your community.
- **Works on the Free plan.** The app handles GitHub Marketplace purchase and plan lifecycle events and verifies every webhook with HMAC-SHA256.

### How it works

1. Install the app on the repositories you choose.
2. Create a Rewuu API key and add it to the app's Worker secrets (one-time setup, guided at `/setup`).
3. Label an issue with `rewuu-feedback`, or publish a release.

The app posts a short comment on the labeled issue containing the Rewuu feedback form link. Everything else stays in your repository and in your Rewuu workspace.

### Permissions

- **Issues: Read and write** — read the label on an issue and post the comment with the feedback form link.
- **Contents: Read-only** — receive release events.
- **Metadata: Read-only** — required for every GitHub App.

No access to source code beyond release metadata. No other permissions are requested.

### Data and privacy

The app reads only the webhook fields it needs: event name and action, issue number and labels, repository name, release tag, installation id, and plan metadata. It does not store feedback responses. Form content and responses live in your Rewuu workspace under your own API key and are governed by the [Rewuu privacy policy](https://rewuu.com/privacy).

### Free plan

The Free plan is $0/month with no paid tiers. Install it on any number of repositories.

### Support

Setup guide: `https://rewuu-github-app.<your-subdomain>.workers.dev/setup`
Documentation: [rewuu.com/docs](https://rewuu.com/docs)
Contact: [rewuu.com](https://rewuu.com)
```

## Pricing plan

| Field | Value |
| --- | --- |
| Plan name | `Free` |
| Monthly price | `$0` |
| Annual price | `$0` |
| Billing | Free, no card required |
| Unit | Flat plan, unlimited repositories |
| Plan description | `Turn labeled issues and published releases into Rewuu feedback forms at no cost.` |

The Free plan is the only plan. The app still handles every Marketplace plan event: `purchased`, `pending_change`, `pending_change_cancelled`, `changed`, `cancelled`.

## Webhook and permissions settings

**Subscribe to events**

- `Issues`
- `Release`
- `Marketplace purchase` (added automatically for Marketplace listings; keep it enabled)

**Repository permissions**

| Permission | Access | Why |
| --- | --- | --- |
| Issues | Read and write | Read labels on issues and post the comment with the Rewuu share link. |
| Contents | Read-only | Receive `release` webhook events. |
| Metadata | Read-only | Required for every GitHub App. |

**Subscribe to events handled by the Worker**

| Event / action | Response |
| --- | --- |
| `ping` | `200 { "ok": true, "pong": true }` |
| `marketplace_purchase` → `purchased` | `200 { "ok": true, "handled": true }` |
| `marketplace_purchase` → `pending_change` | `200 { "ok": true, "handled": true }` |
| `marketplace_purchase` → `pending_change_cancelled` | `200 { "ok": true, "handled": true }` |
| `marketplace_purchase` → `changed` | `200 { "ok": true, "handled": true }` |
| `marketplace_purchase` → `cancelled` | `200 { "ok": true, "handled": true }` |
| `issues` → `labeled` (`feedback`, `rewuu-feedback`) | Creates a share link and comments it on the issue |
| `issues` → any other action or label | `200 { "ok": true, "ignored": true }` |
| `release` → `published` | Creates a Rewuu feedback form for the release |
| `release` → any other action | `200 { "ok": true, "ignored": true }` |

Every delivery is verified with `X-Hub-Signature-256` (HMAC-SHA256 over the raw body, constant-time comparison). Invalid or missing signatures receive `401`.

## Marketplace requirements checklist

- [x] **Real value beyond authentication** — creates Rewuu feedback forms and share links from issues and releases; does not sign users in.
- [x] **Handles `marketplace_purchase`** — `purchased`, `pending_change`, `pending_change_cancelled`, `changed`, and `cancelled` all return `200`.
- [x] **Verifies webhook signatures** — `X-Hub-Signature-256` with constant-time compare.
- [x] **Homepage** — `https://rewuu.com`.
- [x] **Privacy policy** — `https://rewuu.com/privacy`.
- [x] **Support** — `https://rewuu.com/docs`.
- [x] **Pricing** — `https://rewuu.com/pricing`, Free plan at `$0`.
- [x] **Publicly available** — installable by any GitHub account.
- [x] **Minimal permissions** — Issues (read/write), Contents (read), Metadata (read).
- [x] **Wording contract** — enforced by `scripts/wording-scan.mjs` and the test suite.

## Reviewer test plan

No pre-made credentials are bundled; the reviewer uses their own Rewuu workspace and a test repository.

1. Deploy the Worker: `npx wrangler deploy`, then set the four secrets (`GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `REWUU_API_KEY`).
2. In the GitHub App settings, paste the Webhook URL and Setup URL above, subscribe to Issues, Release, and Marketplace purchase, and save the same webhook secret.
3. Install the App on a test repository and open `https://rewuu-github-app.<your-subdomain>.workers.dev/setup?installation_id=<id>` to confirm the setup page.
4. Create a Rewuu API key at <https://rewuu.com/dashboard/settings?section=integrations&view=keys> (Full access) and set it as `REWUU_API_KEY`. Optionally set `REWUU_FEEDBACK_FORM_ID` to a form in the workspace.
5. Open an issue in the test repository, create a label named `rewuu-feedback`, and apply it. Within a few seconds the app comments with a `https://rewuu.com/...` feedback form link.
6. Publish a release in the test repository. The Worker log shows a new Rewuu form named `Feedback for <owner/repo> <tag>` and its link; the same form is recorded for a redelivered event.
7. In the GitHub App's **Advanced** tab, send a **Ping** delivery and confirm `200` with `"pong": true`. Send a request with a bad signature and confirm `401`.
8. Marketplace lifecycle: GitHub sends `marketplace_purchase` events for the Free plan; `purchased`, `changed`, and `cancelled` each return `200` with `"handled": true` (visible in the Advanced tab deliveries).
9. Open `https://rewuu-github-app.<your-subdomain>.workers.dev/health` and confirm `"ok": true`.

## Support and legal links

| Field | URL |
| --- | --- |
| Homepage | `https://rewuu.com` |
| Docs / support | `https://rewuu.com/docs` |
| Pricing | `https://rewuu.com/pricing` |
| Privacy policy | `https://rewuu.com/privacy` |
| API keys | `https://rewuu.com/dashboard/settings?section=integrations&view=keys` |
