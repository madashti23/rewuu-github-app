/**
 * GitHub App client: installation tokens (signed RS256 JWT) and issue comments.
 * Uses only Web Crypto and fetch, so it runs on Cloudflare Workers.
 */

import { createAppJwt } from './crypto.js';

export const DEFAULT_API_BASE_URL = 'https://api.github.com';

export class GitHubError extends Error {
  constructor(message, { code = null, status = 0 } = {}) {
    super(message);
    this.name = 'GitHubError';
    this.code = code;
    this.status = status;
  }
}

function normalizeBaseUrl(value) {
  const text = typeof value === 'string' && value.trim() !== '' ? value.trim() : DEFAULT_API_BASE_URL;
  return text.replace(/\/+$/, '');
}

async function readJson(response) {
  const text = typeof response.text === 'function' ? await response.text() : '';
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class GitHubAppClient {
  constructor({
    appId = '',
    privateKeyPem = '',
    apiBaseUrl = DEFAULT_API_BASE_URL,
    fetchImpl = globalThis.fetch,
    nowSeconds = () => Math.floor(Date.now() / 1000),
  } = {}) {
    this.appId = appId === undefined || appId === null ? '' : String(appId).trim();
    this.privateKeyPem = typeof privateKeyPem === 'string' ? privateKeyPem : '';
    this.apiBaseUrl = normalizeBaseUrl(apiBaseUrl);
    this.fetch = fetchImpl;
    this.nowSeconds = nowSeconds;
  }

  /** Exchange the App JWT for a short-lived installation token. */
  async createInstallationToken(installationId) {
    if (this.appId === '' || this.privateKeyPem.trim() === '') {
      throw new GitHubError('The GitHub App is not configured.', { code: 'missing_config' });
    }
    if (installationId === undefined || installationId === null || String(installationId).trim() === '') {
      throw new GitHubError('An installation id is required.', { code: 'missing_installation' });
    }

    const jwt = await createAppJwt({
      appId: this.appId,
      privateKeyPem: this.privateKeyPem,
      nowSeconds: this.nowSeconds(),
    });

    const url = `${this.apiBaseUrl}/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`;
    const response = await this.fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${jwt}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'rewuu-github-app',
      },
    });
    const payload = await readJson(response);
    if (!response.ok) {
      throw new GitHubError(
        `GitHub refused the installation token request (HTTP ${response.status}).`,
        { code: 'token_failed', status: response.status },
      );
    }
    if (typeof payload?.token !== 'string' || payload.token === '') {
      throw new GitHubError('GitHub did not return an installation token.', { code: 'token_missing' });
    }
    return payload.token;
  }

  /** Post a comment on an issue using an installation token. */
  async createIssueComment({ installationId, repository, issueNumber, body }) {
    const parts = String(repository ?? '').split('/');
    if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
      throw new GitHubError('A repository in owner/name form is required.', { code: 'missing_repository' });
    }
    if (issueNumber === undefined || issueNumber === null || String(issueNumber).trim() === '') {
      throw new GitHubError('An issue number is required.', { code: 'missing_issue' });
    }

    const token = await this.createInstallationToken(installationId);
    const [owner, repo] = parts;
    const url = `${this.apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(String(issueNumber))}/comments`;
    const response = await this.fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'rewuu-github-app',
      },
      body: JSON.stringify({ body }),
    });
    const payload = await readJson(response);
    if (!response.ok) {
      throw new GitHubError(
        `GitHub refused the issue comment (HTTP ${response.status}).`,
        { code: 'comment_failed', status: response.status },
      );
    }
    return payload ?? {};
  }
}
