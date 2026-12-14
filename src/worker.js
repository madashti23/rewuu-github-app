/**
 * Rewuu Feedback Forms — GitHub App (Cloudflare Worker, zero dependencies).
 *
 * Routes:
 *   GET  /                 landing / status page
 *   GET  /health           JSON health check
 *   GET  /setup            post-install setup guide
 *   POST /webhooks/github  GitHub webhook receiver (X-Hub-Signature-256 verified)
 *
 * Webhook events:
 *   ping                  -> 200 { pong: true }
 *   marketplace_purchase  -> acknowledges purchased, pending_change,
 *                            pending_change_cancelled, changed, cancelled (200)
 *   issues (labeled)      -> creates a Rewuu share link, comments it on the issue
 *   release (published)   -> creates a Rewuu feedback form for the release
 */

import { verifyGitHubSignature, uuidFromSeed } from './crypto.js';
import { GitHubAppClient } from './github.js';
import { RewuuClient, isRewuuLink } from './rewuu.js';
import { renderLandingPage, renderSetupPage } from './pages.js';

export const SERVICE_NAME = 'rewuu-github-app';
export const SERVICE_VERSION = '1.0.0';

export const FEEDBACK_LABELS = new Set(['feedback', 'rewuu-feedback']);

export const MARKETPLACE_ACTIONS = new Set([
  'purchased',
  'pending_change',
  'pending_change_cancelled',
  'changed',
  'cancelled',
]);

const DEFAULT_REWUU_BASE_URL = 'https://rewuu.com/api/rest/v1';
const DEFAULT_GITHUB_BASE_URL = 'https://api.github.com';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'",
};

function json(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(status === 405 ? {} : {}),
      ...headers,
    },
  });
}

function html(markup, status = 200) {
  return new Response(markup, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      ...SECURITY_HEADERS,
    },
  });
}

function truncate(value, maxLength) {
  const text = String(value ?? '').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Label names from an issues event payload, lower-cased. */
export function labelNames(issue) {
  const labels = Array.isArray(issue?.labels) ? issue.labels : [];
  return labels
    .map((label) => (typeof label === 'string' ? label : label?.name))
    .filter((name) => typeof name === 'string' && name.trim() !== '')
    .map((name) => name.trim().toLowerCase());
}

/** The comment posted on a labeled issue. */
export function buildIssueComment({ link }) {
  return [
    'Thanks for sharing this with us!',
    '',
    'You can add more detail in this Rewuu feedback form:',
    link,
    '',
    'The form is part of **Rewuu Feedback Forms**. Responses are collected in Rewuu.',
  ].join('\n');
}

export function createWorker(env = {}, deps = {}) {
  const config = env ?? {};
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = deps.log ?? ((entry) => console.log(JSON.stringify(entry)));

  const rewuu = new RewuuClient({
    apiKey: config.REWUU_API_KEY ?? '',
    baseUrl: config.REWUU_API_BASE_URL || DEFAULT_REWUU_BASE_URL,
    fetchImpl,
  });

  const github = new GitHubAppClient({
    appId: config.GITHUB_APP_ID ?? '',
    privateKeyPem: config.GITHUB_APP_PRIVATE_KEY ?? '',
    apiBaseUrl: config.GITHUB_API_BASE_URL || DEFAULT_GITHUB_BASE_URL,
    fetchImpl,
    nowSeconds,
  });

  async function resolveFeedbackForm(repository) {
    const configured = typeof config.REWUU_FEEDBACK_FORM_ID === 'string' ? config.REWUU_FEEDBACK_FORM_ID.trim() : '';
    if (configured !== '') return { id: configured, source: 'configured' };

    const { data } = await rewuu.listForms({ limit: 100 });
    const active = data.find((form) => form && typeof form.id === 'string' && form.status === 'active');
    if (active) return { id: active.id, source: 'active' };

    const created = await rewuu.createForm(
      {
        name: truncate(`GitHub feedback for ${repository}`, 120),
        purpose: truncate(`Collect feedback from GitHub issues in ${repository}.`, 500),
      },
      { idempotencyKey: await uuidFromSeed(`github-form:${repository}`) },
    );
    if (!created || typeof created.id !== 'string' || created.id === '') {
      throw new Error('Rewuu did not return the new form.');
    }
    return { id: created.id, source: 'created' };
  }

  async function handleIssueLabeled(payload) {
    const names = labelNames(payload.issue);
    if (!names.some((name) => FEEDBACK_LABELS.has(name))) {
      return json({ ok: true, event: 'issues', action: 'labeled', ignored: true });
    }

    const installationId = payload.installation?.id;
    const repository = payload.repository?.full_name;
    const issueNumber = payload.issue?.number;
    if (!installationId || typeof repository !== 'string' || repository === '' || !issueNumber) {
      return json({ ok: false, error: 'missing_issue_context' }, { status: 400 });
    }
    if (String(config.REWUU_API_KEY ?? '').trim() === '') {
      return json({ ok: false, error: 'rewuu_not_configured' }, { status: 500 });
    }

    const form = await resolveFeedbackForm(repository);
    const link = await rewuu.createShareLinkAndWait({
      formId: form.id,
      kind: 'general',
      attempts: 4,
      delayMs: 500,
      sleep,
    });
    if (!isRewuuLink(link)) {
      throw new Error('Rewuu returned an unexpected share link.');
    }

    await github.createIssueComment({
      installationId,
      repository,
      issueNumber,
      body: buildIssueComment({ link }),
    });

    log({
      level: 'info',
      event: 'issues',
      action: 'labeled',
      repository,
      issue: issueNumber,
      form_id: form.id,
      form_source: form.source,
      commented: true,
    });
    return json({ ok: true, event: 'issues', action: 'labeled', handled: true });
  }

  async function handleReleasePublished(payload) {
    if (payload.action !== 'published') {
      return json({ ok: true, event: 'release', action: payload.action ?? null, ignored: true });
    }
    if (String(config.REWUU_API_KEY ?? '').trim() === '') {
      return json({ ok: false, error: 'rewuu_not_configured' }, { status: 500 });
    }

    const repository = typeof payload.repository?.full_name === 'string' && payload.repository.full_name !== ''
      ? payload.repository.full_name
      : 'repository';
    const release = payload.release ?? {};
    const tag = String(release.tag_name || release.name || 'release').trim();
    const releaseId = release.id ?? tag;

    const form = await rewuu.createForm(
      {
        name: truncate(`Feedback for ${repository} ${tag}`, 120),
        purpose: truncate(`Collect feedback on the ${tag} release of ${repository}.`, 500),
      },
      { idempotencyKey: await uuidFromSeed(`github-release:${repository}:${releaseId}`) },
    );
    if (!form || typeof form.id !== 'string' || form.id === '') {
      throw new Error('Rewuu did not return the new form.');
    }

    log({
      level: 'info',
      event: 'release',
      action: 'published',
      repository,
      tag,
      form_id: form.id,
      link: form.link ?? null,
    });
    return json({ ok: true, event: 'release', action: 'published', handled: true });
  }

  function handleMarketplacePurchase(payload) {
    const action = typeof payload.action === 'string' ? payload.action : '';
    const purchase = payload.marketplace_purchase ?? {};
    const account = purchase.account && typeof purchase.account === 'object' ? purchase.account : {};

    if (!MARKETPLACE_ACTIONS.has(action)) {
      log({ level: 'info', event: 'marketplace_purchase', action: action || null, ignored: true });
      return json({ ok: true, event: 'marketplace_purchase', action: action || null, ignored: true });
    }

    log({
      level: 'info',
      event: 'marketplace_purchase',
      action,
      plan_id: purchase.plan_id ?? null,
      plan_name: purchase.plan_name ?? null,
      unit_count: purchase.unit_count ?? null,
      effective_date: purchase.effective_date ?? null,
      account: account.login ?? null,
      installation_id: payload.installation?.id ?? null,
    });
    return json({ ok: true, event: 'marketplace_purchase', action, handled: true });
  }

  async function routeEvent(event, payload) {
    switch (event) {
      case 'ping':
        return json({ ok: true, event: 'ping', pong: true });
      case 'marketplace_purchase':
        return handleMarketplacePurchase(payload);
      case 'issues':
        if (payload.action !== 'labeled') {
          return json({ ok: true, event: 'issues', action: payload.action ?? null, ignored: true });
        }
        return handleIssueLabeled(payload);
      case 'release':
        return handleReleasePublished(payload);
      default:
        return json({ ok: true, event: event || null, ignored: true });
    }
  }

  async function handleWebhook(request) {
    const secret = typeof config.GITHUB_WEBHOOK_SECRET === 'string' ? config.GITHUB_WEBHOOK_SECRET : '';
    if (secret === '') {
      log({ level: 'error', message: 'GITHUB_WEBHOOK_SECRET is not configured.' });
      return json({ ok: false, error: 'webhook_not_configured' }, { status: 500 });
    }

    const raw = await request.arrayBuffer();
    const signature = request.headers.get('x-hub-signature-256');
    const valid = await verifyGitHubSignature(secret, raw, signature);
    if (!valid) {
      log({ level: 'warn', event: 'webhook', message: 'invalid signature' });
      return json({ ok: false, error: 'invalid_signature' }, { status: 401 });
    }

    let payload;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return json({ ok: false, error: 'invalid_payload' }, { status: 400 });
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return json({ ok: false, error: 'invalid_payload' }, { status: 400 });
    }

    const event = (request.headers.get('x-github-event') ?? '').trim().toLowerCase();
    const delivery = request.headers.get('x-github-delivery') ?? null;
    log({ level: 'info', event: 'webhook_received', github_event: event || null, action: payload.action ?? null, delivery });

    try {
      return await routeEvent(event, payload);
    } catch (error) {
      log({
        level: 'error',
        event: 'webhook_handler_error',
        github_event: event || null,
        action: payload.action ?? null,
        delivery,
        message: error instanceof Error ? error.message : String(error),
      });
      return json({ ok: false, error: 'handler_failed' }, { status: 502 });
    }
  }

  async function route(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET' } });
      return html(renderLandingPage());
    }

    if (path === '/health') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET' } });
      return json({ ok: true, service: SERVICE_NAME, version: SERVICE_VERSION });
    }

    if (path === '/setup') {
      if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET' } });
      const installationId = (url.searchParams.get('installation_id') ?? '').trim();
      return html(renderSetupPage({ origin: url.origin, installationId }));
    }

    if (path === '/webhooks/github') {
      if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'POST' } });
      return handleWebhook(request);
    }

    return json({ ok: false, error: 'not_found' }, { status: 404 });
  }

  async function fetch(request) {
    try {
      return await route(request);
    } catch (error) {
      log({ level: 'error', event: 'unhandled_error', message: error instanceof Error ? error.message : String(error) });
      return json({ ok: false, error: 'internal_error' }, { status: 500 });
    }
  }

  return { fetch, handle: fetch };
}

export default {
  async fetch(request, env) {
    return createWorker(env).fetch(request);
  },
};
