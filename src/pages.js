/**
 * HTML pages for the worker: landing/status page and the post-install setup guide.
 * Static markup, inline styles only, no scripts, no remote assets.
 */

export const REWUU_HOMEPAGE = 'https://rewuu.com';
export const REWUU_DOCS = 'https://rewuu.com/docs';
export const REWUU_PRICING = 'https://rewuu.com/pricing';
export const REWUU_PRIVACY = 'https://rewuu.com/privacy';
export const REWUU_API_KEYS_URL = 'https://rewuu.com/dashboard/settings?section=integrations&view=keys';
export const GITHUB_APP_URL = 'https://github.com/apps/rewuu-feedback-forms';
export const MARKETPLACE_URL = 'https://github.com/marketplace/rewuu-feedback-forms';

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return entities[character];
  });
}

const STYLES = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    line-height: 1.6;
    color: #1c1b1a;
    background: #f7f6f3;
  }
  main { max-width: 780px; margin: 0 auto; padding: 48px 24px 64px; }
  header.brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
  .mark {
    width: 36px; height: 36px; border-radius: 9px; background: #1f6f5c; color: #fff;
    display: inline-flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 18px;
  }
  .brand strong { font-size: 15px; letter-spacing: 0.01em; }
  h1 { font-size: 34px; line-height: 1.2; margin: 0 0 12px; letter-spacing: -0.01em; }
  h2 { font-size: 20px; margin: 34px 0 10px; }
  p, li { font-size: 16px; }
  .lede { font-size: 18px; color: #4a4642; margin-top: 0; }
  .card {
    background: #fff; border: 1px solid #e4e0da; border-radius: 12px;
    padding: 22px 24px; margin: 22px 0;
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.9em; background: #f0ede8; padding: 2px 6px; border-radius: 5px;
  }
  pre {
    background: #1c1b1a; color: #f7f6f3; padding: 14px 16px; border-radius: 9px;
    overflow-x: auto; font-size: 13px; line-height: 1.55;
  }
  pre code { background: transparent; padding: 0; color: inherit; }
  ol, ul { padding-left: 22px; }
  li { margin: 6px 0; }
  a { color: #1f6f5c; }
  nav.links { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 26px; }
  nav.links a {
    text-decoration: none; border: 1px solid #d5d0c8; border-radius: 999px;
    padding: 7px 14px; font-size: 14px; background: #fff;
  }
  footer { margin-top: 44px; font-size: 13px; color: #6b655f; }
  .note { border-left: 3px solid #1f6f5c; padding: 8px 14px; background: #eef5f2; border-radius: 0 8px 8px 0; }
`;

function layout(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
<main>
${body}
<footer>
  <p>Rewuu Feedback Forms is a GitHub App by <a href="${REWUU_HOMEPAGE}">Rewuu</a>.
  <a href="${REWUU_DOCS}">Docs</a> · <a href="${REWUU_PRIVACY}">Privacy</a> · <a href="${REWUU_PRICING}">Pricing</a></p>
</footer>
</main>
</body>
</html>`;
}

export function renderLandingPage() {
  return layout('Rewuu Feedback Forms — GitHub App', `
<header class="brand"><span class="mark" aria-hidden="true">R</span><strong>Rewuu Feedback Forms</strong></header>
<h1>Turn GitHub issues and releases into Rewuu feedback forms.</h1>
<p class="lede">A free GitHub App that connects your repository to <a href="${REWUU_HOMEPAGE}">Rewuu</a>.</p>

<div class="card">
  <h2 style="margin-top:0">What it does</h2>
  <ul>
    <li><strong>Labeled issues.</strong> Add the <code>rewuu-feedback</code> or <code>feedback</code> label to an issue. The app creates a Rewuu share link and posts it as a comment on the issue.</li>
    <li><strong>Published releases.</strong> When a release is published, the app creates a Rewuu feedback form for that release.</li>
    <li><strong>Marketplace plan events.</strong> Purchase and plan changes are acknowledged, so the Free plan works end to end.</li>
  </ul>
</div>

<div class="card">
  <h2 style="margin-top:0">Service status</h2>
  <p><span aria-hidden="true">●</span> Running. <a href="/health">Health check</a> · <a href="/setup">Setup guide</a></p>
</div>

<nav class="links">
  <a href="${REWUU_HOMEPAGE}">Rewuu</a>
  <a href="${REWUU_DOCS}">Docs</a>
  <a href="${REWUU_PRICING}">Pricing</a>
  <a href="${REWUU_PRIVACY}">Privacy</a>
  <a href="/setup">Setup guide</a>
  <a href="${MARKETPLACE_URL}">GitHub Marketplace</a>
</nav>`);
}

export function renderSetupPage({ origin = '', installationId = '' } = {}) {
  const webhookUrl = `${origin}/webhooks/github`;
  const safeOrigin = escapeHtml(origin || 'https://your-worker.workers.dev');
  const installNote = installationId
    ? `<p class="note">Installation <code>${escapeHtml(installationId)}</code> is connected. Finish the steps below to link it to Rewuu.</p>`
    : '';

  return layout('Set up Rewuu Feedback Forms — GitHub App', `
<header class="brand"><span class="mark" aria-hidden="true">R</span><strong>Rewuu Feedback Forms</strong></header>
<h1>Set up the GitHub App</h1>
<p class="lede">Link your Rewuu workspace and choose which repositories can use it. This takes about five minutes.</p>
${installNote}

<div class="card">
  <h2 style="margin-top:0">1. Install the GitHub App</h2>
  <p>Install the app from <a href="${GITHUB_APP_URL}">github.com/apps/rewuu-feedback-forms</a> and choose the repositories you want to connect. You can install it from the <a href="${MARKETPLACE_URL}">GitHub Marketplace listing</a> as well.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">2. Create a Rewuu API key</h2>
  <p>Open <a href="${REWUU_API_KEYS_URL}">Rewuu → Settings → Integrations → API keys</a> and create a <strong>Full access</strong> key. Copy the <code>rwu_…</code> value when it appears; Rewuu shows it only once.</p>
  <p>The key lets the app create feedback forms and share links. You can revoke it at any time on the same page.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">3. Configure the Worker secrets</h2>
  <p>From the app's Worker directory, set each secret with Wrangler. These values are stored encrypted by Cloudflare and are never shown in this page.</p>
  <pre><code>npx wrangler secret put REWUU_API_KEY
npx wrangler secret put GITHUB_WEBHOOK_SECRET
npx wrangler secret put GITHUB_APP_ID
npx wrangler secret put GITHUB_APP_PRIVATE_KEY</code></pre>
  <ul>
    <li><code>GITHUB_APP_PRIVATE_KEY</code> — the private key GitHub generated for the App (the full PEM, including the begin and end lines).</li>
    <li><code>GITHUB_WEBHOOK_SECRET</code> — the same secret you set under the App's <strong>General → Webhook</strong> settings.</li>
    <li><code>REWUU_API_KEY</code> — the key from step 2.</li>
  </ul>
  <p>Optional: set <code>REWUU_FEEDBACK_FORM_ID</code> to a specific Rewuu feedback form id to receive the share links. Without it, the app uses the first active form in the workspace, or creates one named after the repository.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">4. Configure the GitHub App</h2>
  <p>In the App's settings, set the <strong>Webhook URL</strong> to:</p>
  <pre><code>${escapeHtml(webhookUrl)}</code></pre>
  <p>Set the <strong>Setup URL</strong> to <code>${safeOrigin}/setup</code> and enable <em>Redirect on update</em>. Subscribe to these events:</p>
  <ul>
    <li><strong>Issues</strong> — posts a Rewuu share link when an issue gets the feedback label.</li>
    <li><strong>Release</strong> — creates a Rewuu feedback form for each published release.</li>
    <li><strong>Marketplace purchase</strong> — acknowledges plan purchases and changes.</li>
  </ul>
  <p>Configure repository permissions: <strong>Issues: Read and write</strong>, <strong>Contents: Read-only</strong>, and <strong>Metadata: Read-only</strong>.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">5. Configure the repository</h2>
  <p>Make sure Issues are enabled, then create a label named <code>rewuu-feedback</code> (or <code>feedback</code>). Label an issue with it and the app comments with a Rewuu feedback form link.</p>
  <p>Publish a release to create a feedback form for that release. Each release form is made once; retried deliveries reuse the same request id.</p>
</div>

<div class="card">
  <h2 style="margin-top:0">6. Verify</h2>
  <ul>
    <li>Open <code>${safeOrigin}/health</code> and confirm it reports <code>"ok": true</code>.</li>
    <li>In the GitHub App's <strong>Advanced</strong> tab, send a <strong>Ping</strong> delivery. A <code>200</code> response with <code>"pong": true</code> means the webhook secret matches.</li>
    <li>Label a test issue with <code>rewuu-feedback</code> and check that the comment appears.</li>
  </ul>
</div>

<p class="note">Privacy: the app reads the event name, issue or release details, repository name, and installation id needed to do the work above. It does not store form responses. Feedback forms and share links belong to your Rewuu workspace. Read the <a href="${REWUU_PRIVACY}">Rewuu privacy policy</a> and <a href="${REWUU_DOCS}">docs</a>.</p>`);
}
