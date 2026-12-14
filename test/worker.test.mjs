import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify as verifyRsa } from 'node:crypto';

import workerDefault, {
  createWorker,
  labelNames,
  buildIssueComment,
  FEEDBACK_LABELS,
  MARKETPLACE_ACTIONS,
  SERVICE_NAME,
  SERVICE_VERSION,
} from '../src/worker.js';
import {
  signWebhookPayload,
  verifyGitHubSignature,
  timingSafeEqual,
  base64UrlEncode,
  pemToPkcs8Der,
  createAppJwt,
  uuidFromSeed,
} from '../src/crypto.js';
import { isRewuuLink, RewuuClient, RewuuError } from '../src/rewuu.js';
import { GitHubAppClient, GitHubError } from '../src/github.js';
import {
  renderLandingPage,
  renderSetupPage,
  escapeHtml,
  REWUU_API_KEYS_URL,
  REWUU_HOMEPAGE,
} from '../src/pages.js';
import {
  scanPublicCopy,
  findBannedPhrases,
  BANNED,
} from '../scripts/wording-scan.mjs';

// ---------------------------------------------------------------------------
// Fixtures and helpers
// ---------------------------------------------------------------------------

const WEBHOOK_SECRET = 'test-webhook-secret';
const REWUU_KEY = 'rwu_test_key';
const APP_ID = '12345';
const INSTALLATION_ID = 99;
const FORM_ID = 'form_active_1';
const FORM_LINK = 'https://rewuu.com/f/abc123';
const GITHUB_TOKEN = 'ghs_test_installation_token';

const { publicKey: PUBLIC_KEY_PEM, privateKey: PKCS1_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
const { privateKey: PKCS8_PEM, publicKey: PKCS8_PUBLIC_KEY_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const BASE_ENV = {
  GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
  REWUU_API_KEY: REWUU_KEY,
  GITHUB_APP_ID: APP_ID,
  GITHUB_APP_PRIVATE_KEY: PKCS1_PEM,
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Minimal programmable fetch mock. Each route: { method?, match?, respond }.
 * `match` is a string (substring of the URL) or a predicate (url, call).
 */
function makeMockFetch(routes = []) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    let body;
    if (typeof init.body === 'string' && init.body !== '') {
      body = JSON.parse(init.body);
    }
    const call = { url: String(url), method, headers, body };
    calls.push(call);

    for (const route of routes) {
      if (route.method && route.method !== method) continue;
      if (typeof route.match === 'string' && !call.url.includes(route.match)) continue;
      if (typeof route.match === 'function' && !route.match(call.url, call)) continue;
      const result = typeof route.respond === 'function' ? await route.respond(call, calls) : route.respond;
      if (result instanceof Response) return result;
      return jsonResponse(result.body ?? result, result.status ?? 200);
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function signedWebhook({
  secret = WEBHOOK_SECRET,
  event = 'ping',
  payload = {},
  signature,
  signatureHeader,
  headers = {},
} = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const computed = signature ?? `sha256=${await signWebhookPayload(secret, body)}`;
  const h = new Headers({
    'content-type': 'application/json',
    'x-github-event': event,
    'x-github-delivery': 'delivery-1',
    ...headers,
  });
  if (typeof computed === 'string') h.set('x-hub-signature-256', computed);
  if (typeof signatureHeader === 'string') h.set('x-hub-signature-256', signatureHeader);
  return new Request('https://worker.example/webhooks/github', {
    method: 'POST',
    body,
    headers: h,
  });
}

function makeWorker({ env = BASE_ENV, routes = [], ...deps } = {}) {
  const logs = [];
  const sleeps = [];
  const fetchImpl = makeMockFetch(routes);
  const worker = createWorker(env, {
    fetchImpl,
    nowSeconds: () => 1_700_000_000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (entry) => logs.push(entry),
    ...deps,
  });
  return { worker, fetchImpl, logs, sleeps };
}

function issuePayload(overrides = {}) {
  return {
    action: 'labeled',
    installation: { id: INSTALLATION_ID },
    repository: { full_name: 'acme/widgets' },
    issue: { number: 7, labels: [{ name: 'rewuu-feedback' }] },
    ...overrides,
  };
}

function releasePayload(overrides = {}) {
  return {
    action: 'published',
    installation: { id: INSTALLATION_ID },
    repository: { full_name: 'acme/widgets' },
    release: { id: 42, tag_name: 'v2.0.0' },
    ...overrides,
  };
}

function marketplacePayload(action, overrides = {}) {
  return {
    action,
    effective_date: '2026-12-14',
    marketplace_purchase: {
      account: { login: 'octocat', id: 1 },
      plan_id: 11,
      plan_name: 'Free',
      unit_count: 1,
      ...overrides,
    },
    installation: { id: INSTALLATION_ID },
  };
}

function issueFlowRoutes({ link = FORM_LINK, shareResult } = {}) {
  const routes = [
    {
      method: 'GET',
      match: '/forms',
      respond: { data: [{ id: FORM_ID, status: 'active', link: 'https://rewuu.com/forms/1' }] },
    },
    {
      method: 'POST',
      match: '/events/bulk',
      respond: (call) => {
        if (shareResult) return shareResult(call);
        const entryId = call.body.entries[0].id;
        return {
          batch_id: call.body.batch_id,
          results: [{ id: entryId, status: 'ready', link }],
        };
      },
    },
    {
      method: 'POST',
      match: '/access_tokens',
      respond: { token: GITHUB_TOKEN },
    },
    {
      method: 'POST',
      match: '/comments',
      respond: { id: 555 },
    },
  ];
  return routes;
}

// ---------------------------------------------------------------------------
// crypto.js: HMAC-SHA256 webhook signatures
// ---------------------------------------------------------------------------

test('signWebhookPayload produces the expected hex HMAC-SHA256', async () => {
  const signature = await signWebhookPayload('secret', 'hello');
  assert.match(signature, /^[0-9a-f]{64}$/);
  // Stable known vector: HMAC-SHA256("secret", "hello").
  assert.equal(
    signature,
    '88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b',
  );
});

test('verifyGitHubSignature accepts a valid sha256= signature (raw body bytes)', async () => {
  const body = JSON.stringify({ action: 'labeled', note: 'héllo ✓' });
  const hex = await signWebhookPayload(WEBHOOK_SECRET, body);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, new TextEncoder().encode(body), `sha256=${hex}`), true);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, `sha256=${hex}`), true);
});

test('verifyGitHubSignature accepts upper-case hex and surrounding whitespace', async () => {
  const body = '{"ok":true}';
  const hex = await signWebhookPayload(WEBHOOK_SECRET, body);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, `  sha256=${hex.toUpperCase()}  `), true);
});

test('verifyGitHubSignature rejects an invalid signature', async () => {
  const body = '{"ok":true}';
  const hex = await signWebhookPayload('wrong-secret', body);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, `sha256=${hex}`), false);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, `sha256=${'0'.repeat(64)}`), false);
  // Body changed after signing.
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, `${body} `, `sha256=${hex}`), false);
});

test('verifyGitHubSignature rejects missing or malformed headers', async () => {
  const body = '{"ok":true}';
  const hex = await signWebhookPayload(WEBHOOK_SECRET, body);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, undefined), false);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, null), false);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, ''), false);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, hex), false); // missing prefix
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, `sha1=${hex}`), false);
  assert.equal(await verifyGitHubSignature(WEBHOOK_SECRET, body, 'sha256=abc'), false);
  assert.equal(await verifyGitHubSignature('', body, `sha256=${hex}`), false);
});

test('timingSafeEqual compares equal-length strings', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'ab'), false);
  assert.equal(timingSafeEqual(undefined, 'abc'), false);
});

// ---------------------------------------------------------------------------
// crypto.js: Web Crypto RS256 JWT + PEM handling
// ---------------------------------------------------------------------------

test('base64UrlEncode removes padding and URL-unsafe characters', () => {
  const encoded = base64UrlEncode('a+b/c?');
  assert.equal(encoded.includes('+'), false);
  assert.equal(encoded.includes('/'), false);
  assert.equal(encoded.includes('='), false);
  assert.equal(base64UrlEncode(''), '');
});

test('pemToPkcs8Der accepts PKCS#1 and PKCS#8 PEM and rejects other input', () => {
  const fromPkcs1 = pemToPkcs8Der(PKCS1_PEM);
  const fromPkcs8 = pemToPkcs8Der(PKCS8_PEM);
  assert.equal(fromPkcs1[0], 0x30);
  assert.equal(fromPkcs8[0], 0x30);
  assert.ok(fromPkcs1.length > 0 && fromPkcs8.length > 0);
  // Escaped newlines (as stored in env vars) are accepted.
  assert.deepEqual(pemToPkcs8Der(PKCS1_PEM.replace(/\n/g, '\\n')), fromPkcs1);
  assert.throws(() => pemToPkcs8Der('not a key'), /PEM private key/);
  assert.throws(() => pemToPkcs8Der(''), /PEM private key/);
});

test('createAppJwt signs a verifiable RS256 JWT with expected claims', async () => {
  const nowSeconds = 1_700_000_000;
  const jwt = await createAppJwt({
    appId: APP_ID,
    privateKeyPem: PKCS1_PEM,
    nowSeconds,
  });
  const parts = jwt.split('.');
  assert.equal(parts.length, 3);

  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  assert.deepEqual(header, { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(payload, {
    iat: nowSeconds - 60,
    exp: nowSeconds + 540,
    iss: APP_ID,
  });
  assert.equal(payload.exp - payload.iat, 600);

  const valid = verifyRsa(
    'RSA-SHA256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    PUBLIC_KEY_PEM,
    Buffer.from(parts[2], 'base64url'),
  );
  assert.equal(valid, true);

  // Tampering with the payload invalidates the signature.
  const tampered = `${parts[0]}.${base64UrlEncode(JSON.stringify({ ...payload, iss: '99999' }))}.${parts[2]}`;
  const [h, p, s] = tampered.split('.');
  assert.equal(
    verifyRsa('RSA-SHA256', Buffer.from(`${h}.${p}`), PUBLIC_KEY_PEM, Buffer.from(s, 'base64url')),
    false,
  );
});

test('createAppJwt works with a PKCS#8 PEM and rejects missing app id', async () => {
  const jwt = await createAppJwt({
    appId: APP_ID,
    privateKeyPem: PKCS8_PEM,
    nowSeconds: 1_700_000_000,
  });
  const [header, payload, signature] = jwt.split('.');
  assert.equal(
    verifyRsa(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      PKCS8_PUBLIC_KEY_PEM,
      Buffer.from(signature, 'base64url'),
    ),
    true,
  );
  await assert.rejects(
    () => createAppJwt({ appId: '', privateKeyPem: PKCS1_PEM }),
    /GITHUB_APP_ID is not configured/,
  );
});

test('uuidFromSeed is deterministic, version 4 shaped, and seed dependent', async () => {
  const a = await uuidFromSeed('github-form:acme/widgets');
  const b = await uuidFromSeed('github-form:acme/widgets');
  const c = await uuidFromSeed('github-form:acme/other');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

// ---------------------------------------------------------------------------
// Worker: webhook signature enforcement & ping
// ---------------------------------------------------------------------------

test('webhook returns 500 when GITHUB_WEBHOOK_SECRET is not configured', async () => {
  const { worker, logs } = makeWorker({ env: { ...BASE_ENV, GITHUB_WEBHOOK_SECRET: '' } });
  const request = await signedWebhook({ secret: WEBHOOK_SECRET, payload: {} });
  const response = await worker.fetch(request);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'webhook_not_configured' });
  assert.ok(logs.some((entry) => entry.level === 'error'));
});

test('webhook rejects a missing signature with 401', async () => {
  const { worker, fetchImpl } = makeWorker();
  const request = await signedWebhook({ payload: {} });
  request.headers.delete('x-hub-signature-256');
  const response = await worker.fetch(request);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: 'invalid_signature' });
  assert.equal(fetchImpl.calls.length, 0);
});

test('webhook rejects an invalid signature with 401', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(await signedWebhook({ signature: `sha256=${'a'.repeat(64)}`, payload: {} }));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: 'invalid_signature' });
});

test('ping event returns 200 with pong true', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(await signedWebhook({ event: 'ping', payload: { zen: 'Keep it logically awesome.' } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, event: 'ping', pong: true });
});

test('webhook rejects invalid JSON and non-object payloads with 400', async () => {
  const { worker } = makeWorker();
  const badJson = await worker.fetch(await signedWebhook({ event: 'ping', payload: '{not json' }));
  assert.equal(badJson.status, 400);
  assert.deepEqual(await badJson.json(), { ok: false, error: 'invalid_payload' });

  const arrayPayload = await worker.fetch(await signedWebhook({ event: 'ping', payload: '[1,2,3]' }));
  assert.equal(arrayPayload.status, 400);
  assert.deepEqual(await arrayPayload.json(), { ok: false, error: 'invalid_payload' });

  const nullPayload = await worker.fetch(await signedWebhook({ event: 'ping', payload: 'null' }));
  assert.equal(nullPayload.status, 400);
});

test('unknown events are acknowledged and ignored', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(await signedWebhook({ event: 'star', payload: { action: 'created' } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, event: 'star', ignored: true });
});

// ---------------------------------------------------------------------------
// Worker: marketplace_purchase actions
// ---------------------------------------------------------------------------

test('every marketplace_purchase lifecycle action returns handled 200', async () => {
  for (const action of ['purchased', 'pending_change', 'pending_change_cancelled', 'changed', 'cancelled']) {
    const { worker, logs } = makeWorker();
    const response = await worker.fetch(
      await signedWebhook({ event: 'marketplace_purchase', payload: marketplacePayload(action) }),
    );
    assert.equal(response.status, 200, `action=${action}`);
    assert.deepEqual(await response.json(), {
      ok: true,
      event: 'marketplace_purchase',
      action,
      handled: true,
    });
    const entry = logs.find((log) => log.event === 'marketplace_purchase');
    assert.ok(entry, `log for action=${action}`);
    assert.equal(entry.action, action);
    assert.equal(entry.plan_id, 11);
    assert.equal(entry.plan_name, 'Free');
    assert.equal(entry.unit_count, 1);
    assert.equal(entry.account, 'octocat');
    assert.equal(entry.installation_id, INSTALLATION_ID);
  }
  assert.equal(MARKETPLACE_ACTIONS.size, 5);
});

test('unknown marketplace_purchase actions are ignored with 200', async () => {
  const { worker, logs } = makeWorker();
  const response = await worker.fetch(
    await signedWebhook({ event: 'marketplace_purchase', payload: marketplacePayload('mystery') }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    event: 'marketplace_purchase',
    action: 'mystery',
    ignored: true,
  });
  assert.ok(logs.some((log) => log.event === 'marketplace_purchase' && log.ignored === true));
});

test('marketplace_purchase tolerates a missing action and purchase object', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(await signedWebhook({ event: 'marketplace_purchase', payload: {} }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    event: 'marketplace_purchase',
    action: null,
    ignored: true,
  });
});

// ---------------------------------------------------------------------------
// Worker: issues event
// ---------------------------------------------------------------------------

test('labelNames normalizes string and object labels', () => {
  assert.deepEqual(labelNames({ labels: ['Feedback', { name: ' Rewuu-Feedback ' }, null, { name: '' }] }), [
    'feedback',
    'rewuu-feedback',
  ]);
  assert.deepEqual(labelNames({}), []);
  assert.deepEqual(labelNames(undefined), []);
  assert.equal(FEEDBACK_LABELS.has('feedback'), true);
  assert.equal(FEEDBACK_LABELS.has('rewuu-feedback'), true);
});

test('issues labeled with feedback creates a share link and comments on the issue', async () => {
  const { worker, fetchImpl, logs } = makeWorker({ routes: issueFlowRoutes() });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    event: 'issues',
    action: 'labeled',
    handled: true,
  });

  // Rewuu: list forms, then create a share link.
  const listCall = fetchImpl.calls.find((call) => call.method === 'GET' && call.url.includes('/forms'));
  assert.ok(listCall);
  assert.equal(listCall.headers.Authorization, `Bearer ${REWUU_KEY}`);

  const shareCall = fetchImpl.calls.find((call) => call.method === 'POST' && call.url.endsWith('/events/bulk'));
  assert.ok(shareCall);
  assert.equal(shareCall.body.form_id, FORM_ID);
  assert.equal(shareCall.body.kind, 'general');
  assert.equal(shareCall.body.entries.length, 1);
  assert.equal(typeof shareCall.body.entries[0].id, 'string');
  assert.equal(typeof shareCall.body.batch_id, 'string');

  // GitHub: exchange JWT for an installation token.
  const tokenCall = fetchImpl.calls.find((call) => call.url.endsWith('/access_tokens'));
  assert.ok(tokenCall);
  assert.equal(tokenCall.url, `https://api.github.com/app/installations/${INSTALLATION_ID}/access_tokens`);
  assert.match(tokenCall.headers.Authorization, /^Bearer [^.]+\.[^.]+\.[^.]+$/);
  const jwtPayload = JSON.parse(Buffer.from(tokenCall.headers.Authorization.split(' ')[1].split('.')[1], 'base64url').toString());
  assert.equal(jwtPayload.iss, APP_ID);
  assert.equal(jwtPayload.exp - jwtPayload.iat, 600);

  // GitHub: comment with the share link.
  const commentCall = fetchImpl.calls.find((call) => call.url.endsWith('/comments'));
  assert.ok(commentCall);
  assert.equal(commentCall.url, 'https://api.github.com/repos/acme/widgets/issues/7/comments');
  assert.equal(commentCall.headers.Authorization, `Bearer ${GITHUB_TOKEN}`);
  assert.equal(commentCall.body.body, buildIssueComment({ link: FORM_LINK }));
  assert.ok(commentCall.body.body.includes(FORM_LINK));

  const info = logs.find((entry) => entry.event === 'issues' && entry.handled !== false);
  assert.equal(info.repository, 'acme/widgets');
  assert.equal(info.issue, 7);
  assert.equal(info.form_id, FORM_ID);
  assert.equal(info.form_source, 'active');
  assert.equal(info.commented, true);
});

test('issues with the configured form id skip listing forms', async () => {
  const { worker, fetchImpl } = makeWorker({
    env: { ...BASE_ENV, REWUU_FEEDBACK_FORM_ID: 'form_configured' },
    routes: issueFlowRoutes(),
  });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 200);
  assert.equal(fetchImpl.calls.some((call) => call.method === 'GET' && call.url.includes('/forms')), false);
  const shareCall = fetchImpl.calls.find((call) => call.method === 'POST' && call.url.endsWith('/events/bulk'));
  assert.equal(shareCall.body.form_id, 'form_configured');
});

test('issues create a repository-named form when no active form exists', async () => {
  const routes = issueFlowRoutes();
  routes[0] = { method: 'GET', match: '/forms', respond: { data: [] } };
  routes.splice(1, 0, {
    method: 'POST',
    match: (url) => url.endsWith('/forms'),
    respond: { id: 'form_created', link: 'https://rewuu.com/forms/created' },
  });
  const { worker, fetchImpl, logs } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 200);
  const createCall = fetchImpl.calls.find((call) => call.method === 'POST' && call.url.endsWith('/forms'));
  assert.ok(createCall);
  assert.equal(createCall.body.name, 'GitHub feedback for acme/widgets');
  assert.match(createCall.body.purpose, /acme\/widgets/);
  assert.equal(createCall.headers['Idempotency-Key'], await uuidFromSeed('github-form:acme/widgets'));
  const shareCall = fetchImpl.calls.find((call) => call.method === 'POST' && call.url.endsWith('/events/bulk'));
  assert.equal(shareCall.body.form_id, 'form_created');
  const info = logs.find((entry) => entry.event === 'issues');
  assert.equal(info.form_source, 'created');
  assert.equal(info.form_id, 'form_created');
});

test('issues polls a pending share-link batch until the link appears', async () => {
  let polls = 0;
  const routes = issueFlowRoutes({
    shareResult: (call) => ({
      batch_id: call.body.batch_id,
      results: [{ id: call.body.entries[0].id, status: 'pending' }],
    }),
  });
  routes.splice(2, 0, {
    method: 'GET',
    match: (url) => url.includes('/events/bulk/'),
    respond: (call) => {
      polls += 1;
      if (polls < 2) {
        return { results: [{ id: extractEntryId(call.url), status: 'pending' }] };
      }
      return { results: [{ id: extractEntryId(call.url), status: 'ready', link: FORM_LINK }] };
    },
  });
  const { worker, sleeps, fetchImpl } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 200);
  assert.equal(polls, 2);
  assert.deepEqual(sleeps, [500, 500]);
  const commentCall = fetchImpl.calls.find((call) => call.url.endsWith('/comments'));
  assert.ok(commentCall.body.body.includes(FORM_LINK));
});

function extractEntryId() {
  // The pending batch response echoes the original entry id; the mock can use any
  // id because the client falls back to the first result in the list.
  return 'unknown-entry';
}

test('issues fail with 502 if Rewuu never produces a share link', async () => {
  const routes = issueFlowRoutes({
    shareResult: (call) => ({
      batch_id: call.body.batch_id,
      results: [{ id: call.body.entries[0].id, status: 'pending' }],
    }),
  });
  routes.splice(2, 0, {
    method: 'GET',
    match: (url) => url.includes('/events/bulk/'),
    respond: (call) => ({ results: [{ id: 'unknown', status: 'pending', link: null }] }),
  });
  const { worker, sleeps, logs } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false, error: 'handler_failed' });
  assert.equal(sleeps.length, 4);
  assert.ok(logs.some((entry) => entry.level === 'error' && entry.event === 'webhook_handler_error'));
});

test('issues reject a non-Rewuu share link before commenting', async () => {
  const routes = issueFlowRoutes({ link: 'https://evil.example/form' });
  const { worker, fetchImpl } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false, error: 'handler_failed' });
  assert.equal(fetchImpl.calls.some((call) => call.url.endsWith('/comments')), false);
});

test('issues ignores non-labeled actions and non-feedback labels', async () => {
  const routes = issueFlowRoutes();
  {
    const { worker, fetchImpl } = makeWorker({ routes });
    const response = await worker.fetch(
      await signedWebhook({ event: 'issues', payload: issuePayload({ action: 'opened' }) }),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      event: 'issues',
      action: 'opened',
      ignored: true,
    });
    assert.equal(fetchImpl.calls.length, 0);
  }
  {
    const { worker, fetchImpl } = makeWorker({ routes });
    const payload = issuePayload({ issue: { number: 7, labels: [{ name: 'bug' }] } });
    const response = await worker.fetch(await signedWebhook({ event: 'issues', payload }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      event: 'issues',
      action: 'labeled',
      ignored: true,
    });
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test('issues accepts the plain feedback label and string labels, case-insensitively', async () => {
  const { worker, fetchImpl } = makeWorker({ routes: issueFlowRoutes() });
  const payload = issuePayload({ issue: { number: 8, labels: ['Feedback'] } });
  const response = await worker.fetch(await signedWebhook({ event: 'issues', payload }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).handled, true);
  assert.equal(fetchImpl.calls.some((call) => call.url.endsWith('/comments')), true);
});

test('issues returns 400 when issue context is missing', async () => {
  const { worker, fetchImpl } = makeWorker({ routes: issueFlowRoutes() });
  const response = await worker.fetch(
    await signedWebhook({
      event: 'issues',
      payload: issuePayload({ installation: undefined }),
    }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { ok: false, error: 'missing_issue_context' });
  assert.equal(fetchImpl.calls.length, 0);
});

test('issues returns 500 when REWUU_API_KEY is not configured', async () => {
  const { worker, fetchImpl } = makeWorker({
    env: { ...BASE_ENV, REWUU_API_KEY: '   ' },
    routes: issueFlowRoutes(),
  });
  const response = await worker.fetch(
    await signedWebhook({ event: 'issues', payload: issuePayload() }),
  );
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'rewuu_not_configured' });
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------------------------------------------------------------------------
// Worker: release event
// ---------------------------------------------------------------------------

test('release published creates a feedback form with a stable idempotency key', async () => {
  const routes = [
    {
      method: 'POST',
      match: (url) => url.endsWith('/forms'),
      respond: { id: 'form_release_42', link: 'https://rewuu.com/forms/release' },
    },
  ];
  const { worker, fetchImpl, logs } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'release', payload: releasePayload() }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    event: 'release',
    action: 'published',
    handled: true,
  });

  const call = fetchImpl.calls.find((entry) => entry.method === 'POST' && entry.url.endsWith('/forms'));
  assert.ok(call);
  assert.equal(call.url, 'https://rewuu.com/api/rest/v1/forms');
  assert.equal(call.headers.Authorization, `Bearer ${REWUU_KEY}`);
  assert.equal(call.body.name, 'Feedback for acme/widgets v2.0.0');
  assert.equal(call.body.purpose, 'Collect feedback on the v2.0.0 release of acme/widgets.');
  const expectedKey = await uuidFromSeed('github-release:acme/widgets:42');
  assert.equal(call.headers['Idempotency-Key'], expectedKey);

  const info = logs.find((entry) => entry.event === 'release');
  assert.equal(info.repository, 'acme/widgets');
  assert.equal(info.tag, 'v2.0.0');
  assert.equal(info.form_id, 'form_release_42');
  assert.equal(info.link, 'https://rewuu.com/forms/release');

  // A redelivery of the same release reuses the same idempotency key.
  const second = await worker.fetch(
    await signedWebhook({ event: 'release', payload: releasePayload() }),
  );
  assert.equal(second.status, 200);
  const formCalls = fetchImpl.calls.filter((entry) => entry.method === 'POST' && entry.url.endsWith('/forms'));
  assert.equal(formCalls.length, 2);
  assert.equal(formCalls[1].headers['Idempotency-Key'], expectedKey);
});

test('release falls back to release name/tag and repository defaults', async () => {
  const routes = [
    {
      method: 'POST',
      match: (url) => url.endsWith('/forms'),
      respond: { id: 'form_release_named' },
    },
  ];
  const { worker, fetchImpl } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({
      event: 'release',
      payload: { action: 'published', release: { id: 5, name: 'Autumn Update' } },
    }),
  );
  assert.equal(response.status, 200);
  const call = fetchImpl.calls.find((entry) => entry.method === 'POST');
  assert.equal(call.body.name, 'Feedback for repository Autumn Update');
  assert.equal(call.headers['Idempotency-Key'], await uuidFromSeed('github-release:repository:5'));
});

test('release non-published actions are ignored without calling Rewuu', async () => {
  const { worker, fetchImpl } = makeWorker({ routes: [] });
  const response = await worker.fetch(
    await signedWebhook({
      event: 'release',
      payload: releasePayload({ action: 'edited' }),
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    event: 'release',
    action: 'edited',
    ignored: true,
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('release returns 500 when REWUU_API_KEY is not configured', async () => {
  const { worker, fetchImpl } = makeWorker({
    env: { ...BASE_ENV, REWUU_API_KEY: '' },
    routes: [],
  });
  const response = await worker.fetch(
    await signedWebhook({ event: 'release', payload: releasePayload() }),
  );
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'rewuu_not_configured' });
  assert.equal(fetchImpl.calls.length, 0);
});

test('release returns 502 when Rewuu does not return a form id', async () => {
  const routes = [
    {
      method: 'POST',
      match: (url) => url.endsWith('/forms'),
      respond: { name: 'no id' },
    },
  ];
  const { worker } = makeWorker({ routes });
  const response = await worker.fetch(
    await signedWebhook({ event: 'release', payload: releasePayload() }),
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false, error: 'handler_failed' });
});

// ---------------------------------------------------------------------------
// Worker: /health, /setup, and other routes
// ---------------------------------------------------------------------------

test('GET /health returns service status JSON', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(new Request('https://worker.example/health'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
  });
  assert.equal(SERVICE_NAME, 'rewuu-github-app');
  assert.equal(SERVICE_VERSION, '1.0.0');

  // Trailing slash is normalized.
  const slashed = await worker.fetch(new Request('https://worker.example/health/'));
  assert.equal(slashed.status, 200);
  assert.equal((await slashed.json()).ok, true);
});

test('non-GET methods on /health, /setup, and / return 405 with Allow', async () => {
  const { worker } = makeWorker();
  for (const path of ['/health', '/setup', '/']) {
    const response = await worker.fetch(new Request(`https://worker.example${path}`, { method: 'POST' }));
    assert.equal(response.status, 405, path);
    assert.equal(response.headers.get('Allow'), 'GET');
    assert.deepEqual(await response.json(), { ok: false, error: 'method_not_allowed' });
  }
});

test('GET /webhooks/github returns 405 with Allow POST', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(new Request('https://worker.example/webhooks/github'));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'POST');
  assert.deepEqual(await response.json(), { ok: false, error: 'method_not_allowed' });
});

test('unknown routes return 404', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(new Request('https://worker.example/nope'));
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false, error: 'not_found' });
});

test('GET /setup renders the setup guide with origin, webhook URL, and escaped installation id', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(
    new Request('https://worker.example/setup?installation_id=4242'),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  const page = await response.text();
  assert.match(page, /Set up the GitHub App/);
  assert.ok(page.includes('https://worker.example/webhooks/github'));
  assert.ok(page.includes('https://worker.example/setup'));
  assert.ok(page.includes(REWUU_API_KEYS_URL));
  assert.ok(page.includes('4242'));
  assert.ok(page.includes('REWUU_API_KEY'));
  assert.ok(page.includes('GITHUB_WEBHOOK_SECRET'));
  assert.equal(page.includes('<script'), false);
});

test('GET /setup escapes a hostile installation id and works without one', async () => {
  const { worker } = makeWorker();
  const hostile = await worker.fetch(
    new Request(`https://worker.example/setup?installation_id=${encodeURIComponent('"><script>alert(1)</script>')}`),
  );
  const page = await hostile.text();
  assert.equal(page.includes('<script>alert(1)</script>'), false);
  assert.ok(page.includes('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));

  const bare = await worker.fetch(new Request('https://worker.example/setup'));
  assert.equal(bare.status, 200);
  assert.ok((await bare.text()).includes('https://worker.example/webhooks/github'));
});

test('GET / renders the landing page with security headers', async () => {
  const { worker } = makeWorker();
  const response = await worker.fetch(new Request('https://worker.example/'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const page = await response.text();
  assert.match(page, /Rewuu Feedback Forms/);
  assert.ok(page.includes(REWUU_HOMEPAGE));
  assert.ok(page.includes('href="/health"'));
  assert.ok(page.includes('href="/setup"'));
  assert.equal(page.includes('<script'), false);

  // renderLandingPage is exported and deterministic.
  assert.equal(renderLandingPage(), page);
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.ok(renderSetupPage({ origin: 'https://example.test', installationId: '7' }).includes('https://example.test/webhooks/github'));
});

test('default export fetch routes /health', async () => {
  const response = await workerDefault.fetch(new Request('https://worker.example/health'), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
  });
});

// ---------------------------------------------------------------------------
// Rewuu / GitHub clients (supporting behavior)
// ---------------------------------------------------------------------------

test('isRewuuLink only accepts https://rewuu.com links without credentials', () => {
  assert.equal(isRewuuLink('https://rewuu.com/f/abc'), true);
  assert.equal(isRewuuLink('https://rewuu.com'), true);
  assert.equal(isRewuuLink('http://rewuu.com/f/abc'), false);
  assert.equal(isRewuuLink('https://evil.com/f/abc'), false);
  assert.equal(isRewuuLink('https://rewuu.com.evil.com/f/abc'), false);
  assert.equal(isRewuuLink('https://sub.rewuu.com/f/abc'), false);
  assert.equal(isRewuuLink('https://user:pass@rewuu.com/f/abc'), false);
  assert.equal(isRewuuLink('not a url'), false);
  assert.equal(isRewuuLink(''), false);
  assert.equal(isRewuuLink(null), false);
});

test('RewuuClient throws missing_key without an API key and maps API errors', async () => {
  const client = new RewuuClient({ apiKey: '', fetchImpl: async () => jsonResponse({}) });
  await assert.rejects(
    () => client.me(),
    (error) => error instanceof RewuuError && error.code === 'missing_key',
  );

  const errorClient = new RewuuClient({
    apiKey: REWUU_KEY,
    fetchImpl: async () =>
      jsonResponse({ error: { code: 'forbidden', message: 'Key lacks access.' } }, 403),
  });
  await assert.rejects(
    () => errorClient.me(),
    (error) => error instanceof RewuuError && error.code === 'forbidden' && error.status === 403 && /Key lacks access/.test(error.message),
  );

  const networkClient = new RewuuClient({
    apiKey: REWUU_KEY,
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  await assert.rejects(
    () => networkClient.me(),
    (error) => error instanceof RewuuError && error.code === 'network_error',
  );
});

test('GitHubAppClient rejects missing config and repository shape', async () => {
  const client = new GitHubAppClient({ appId: '', privateKeyPem: '', fetchImpl: async () => jsonResponse({}) });
  await assert.rejects(
    () => client.createInstallationToken(INSTALLATION_ID),
    (error) => error instanceof GitHubError && error.code === 'missing_config',
  );

  const configured = new GitHubAppClient({
    appId: APP_ID,
    privateKeyPem: PKCS1_PEM,
    fetchImpl: async () => jsonResponse({}),
  });
  await assert.rejects(
    () => configured.createInstallationToken(''),
    (error) => error instanceof GitHubError && error.code === 'missing_installation',
  );
  await assert.rejects(
    () => configured.createIssueComment({ installationId: INSTALLATION_ID, repository: 'bad', issueNumber: 1, body: 'x' }),
    (error) => error instanceof GitHubError && error.code === 'missing_repository',
  );
});

// ---------------------------------------------------------------------------
// Wording contract
// ---------------------------------------------------------------------------

test('public copy passes the wording contract with zero findings', async () => {
  const findings = await scanPublicCopy();
  assert.deepEqual(findings, []);
  assert.ok(BANNED.length >= 18);
});

test('rendered pages, issue comment, and setup copy contain no banned phrases', () => {
  const surfaces = [
    ['landing', renderLandingPage()],
    ['setup', renderSetupPage({ origin: 'https://worker.example', installationId: '7' })],
    ['comment', buildIssueComment({ link: FORM_LINK })],
    ['setup-escaped', renderSetupPage({ origin: 'https://worker.example', installationId: '<x>' })],
  ];
  for (const [name, text] of surfaces) {
    assert.deepEqual(findBannedPhrases(text), [], name);
  }
});

test('wording scanner detects banned phrases and competitors', () => {
  const bannedTerm = ['inter', 'view'].join('');
  const competitor = ['type', 'form'].join('');
  assert.ok(findBannedPhrases(`Please fill out this ${bannedTerm}.`).length > 0);
  assert.ok(findBannedPhrases(`We switched from ${competitor}.`).length > 0);
  assert.deepEqual(findBannedPhrases('A feedback form for every release.'), []);
});
