/**
 * Rewuu REST API client for the GitHub App.
 *
 * Base URL: https://rewuu.com/api/rest/v1
 * Auth:     Authorization: Bearer rwu_…
 * Errors:   { "error": { "code": "...", "message": "..." } }
 *
 * Shares the request/response shapes of the live Rewuu API (see the Rewuu Feedback Forms
 * browser extension client and the Rewuu n8n node).
 */

export const DEFAULT_BASE_URL = 'https://rewuu.com/api/rest/v1';
export const REWUU_ORIGIN = 'https://rewuu.com';
export const REWUU_API_KEYS_URL = 'https://rewuu.com/dashboard/settings?section=integrations&view=keys';

const STATUS_MESSAGES = {
  400: 'Rewuu refused the request.',
  401: 'The API key is not valid.',
  403: 'This API key cannot do that.',
  404: 'Not found.',
  409: 'Rewuu could not complete that because of a conflict.',
  410: 'That is no longer available.',
  413: 'The request was too large.',
  415: 'Rewuu could only read JSON.',
  429: 'Too many requests. Try again shortly.',
  500: 'Something went wrong in Rewuu. Try again.',
  503: 'Rewuu is unavailable right now. Try again shortly.',
};

export class RewuuError extends Error {
  constructor(message, { code = null, status = 0 } = {}) {
    super(message);
    this.name = 'RewuuError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeBaseUrl(value) {
  const text = typeof value === 'string' && value.trim() !== '' ? value.trim() : DEFAULT_BASE_URL;
  return text.replace(/\/+$/, '');
}

/** Only an https://rewuu.com address may be posted back to GitHub as a share link. */
export function isRewuuLink(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'rewuu.com' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function entryOf(payload, entryId) {
  const list = Array.isArray(payload?.results)
    ? payload.results
    : Array.isArray(payload?.entries)
      ? payload.entries
      : [];
  return list.find((entry) => entry && entry.id === entryId) ?? list[0] ?? null;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class RewuuClient {
  constructor({ apiKey = '', baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch } = {}) {
    this.apiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.fetch = fetchImpl;
  }

  async request(method, path, { query, body, headers } = {}) {
    if (this.apiKey === '') {
      throw new RewuuError('A Rewuu API key is not configured.', { code: 'missing_key' });
    }
    if (typeof this.fetch !== 'function') {
      throw new RewuuError('This runtime cannot reach Rewuu.', { code: 'network_error' });
    }

    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
      }
    }

    const requestHeaders = {
      Accept: 'application/json',
      ...(headers ?? {}),
      Authorization: `Bearer ${this.apiKey}`,
    };
    const init = { method, headers: requestHeaders };
    if (body !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await this.fetch(url.toString(), init);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw new RewuuError('Could not reach Rewuu. Check the connection and try again.', {
        code: 'network_error',
      });
    }

    const text = typeof response.text === 'function' ? await response.text() : '';
    let payload = null;
    if (text !== '') {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const apiError = payload && typeof payload === 'object' ? payload.error : null;
      const message =
        typeof apiError?.message === 'string' && apiError.message.trim() !== ''
          ? apiError.message.trim()
          : STATUS_MESSAGES[response.status] ?? `Rewuu answered HTTP ${response.status}.`;
      const code = typeof apiError?.code === 'string' ? apiError.code : 'http_error';
      throw new RewuuError(message, { code, status: response.status });
    }

    return payload ?? {};
  }

  /** The business the key belongs to, and what the key may do. */
  me() {
    return this.request('GET', '/me');
  }

  /** The business's feedback forms, newest first. */
  async listForms({ limit = 100, cursor } = {}) {
    const payload = await this.request('GET', '/forms', { query: { limit, cursor } });
    return {
      data: Array.isArray(payload?.data) ? payload.data : [],
      next_cursor: typeof payload?.next_cursor === 'string' && payload.next_cursor !== '' ? payload.next_cursor : null,
    };
  }

  /** Make and publish a feedback form; Rewuu returns it with its link. */
  createForm({ name, purpose }, { idempotencyKey } = {}) {
    return this.request('POST', '/forms', {
      body: {
        name: String(name ?? '').trim(),
        purpose: String(purpose ?? '').trim(),
      },
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
  }

  /** Ask Rewuu for one share link. Needs a full-access key. */
  createShareLink({ formId, kind = 'general', entryId, batchId }) {
    return this.request('POST', '/events/bulk', {
      body: {
        form_id: formId,
        batch_id: batchId,
        kind,
        entries: [{ id: entryId }],
      },
    });
  }

  /** Read a link batch made earlier (available for 24 hours). */
  getShareBatch(batchId) {
    return this.request('GET', `/events/bulk/${encodeURIComponent(batchId)}`);
  }

  /**
   * Create a share link and wait for it when Rewuu answers with a pending batch.
   * Returns the link, or throws RewuuError code `link_pending` when none appears.
   */
  async createShareLinkAndWait({
    formId,
    kind = 'general',
    entryId = crypto.randomUUID(),
    batchId = crypto.randomUUID(),
    attempts = 4,
    delayMs = 500,
    sleep = defaultSleep,
  }) {
    if (typeof formId !== 'string' || formId.trim() === '') {
      throw new RewuuError('A feedback form is needed before a share link can be made.', {
        code: 'missing_form',
      });
    }

    const created = await this.createShareLink({ formId, kind, entryId, batchId });
    let entry = entryOf(created, entryId);
    if (entry?.link) return entry.link;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (entry?.status && entry.status !== 'pending') break;
      await sleep(delayMs);
      const batch = await this.getShareBatch(batchId);
      entry = entryOf(batch, entryId);
      if (entry?.link) return entry.link;
    }

    throw new RewuuError('Rewuu did not return a share link in time.', { code: 'link_pending' });
  }
}
