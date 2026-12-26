/**
 * The REST half of the Live Interactions API: creating an interaction and minting a browser token.
 *
 * Built on `node:https` rather than `fetch` so that an HTTP proxy is honoured through one explicit agent, the
 * same one the WebSocket uses; Node's built-in fetch ignores `HTTPS_PROXY` unless the process was started with a
 * special flag.
 */

import http from 'node:http';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { type CreateInteractionBody, isRecord, LIVE_API_VERSION, LIVE_BASE_URL } from './protocol.ts';

/** Codes that share a retryable HTTP status and yet will not go away by trying again soon. */
const NOT_WORTH_RETRYING = new Set(['quota_exceeded', 'payment_required', 'unimplemented']);
/** A wait the API asks for that is longer than this is not one to sit out in the middle of a service. */
const LONGEST_WORTH_WAITING_MS = 5 * 60_000;

/** A failed call to the API, with what Google said. `status` is the HTTP status, 0 when there was none. */
export class LiveApiError extends Error {
  readonly status: number;
  /**
   * The machine-readable code, when the answer had one. The Interactions API documents snake_case codes
   * (`invalid_request`, `rate_limit_exceeded`, `quota_exceeded`); a request turned away before it reaches the
   * API, as one with a bad key is, carries Google's general status name instead (`INVALID_ARGUMENT`).
   */
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'LiveApiError';
    this.status = status;
    this.code = code;
  }

  /**
   * How long the API says to wait, when it says: "Please retry in 1h51m45s" is 6,705,000. Null otherwise.
   */
  get retryAfterMs(): number | null {
    const match = /retry in ((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i.exec(this.message);
    const span = match?.[1] ?? '';
    if (span === '') return null;
    const part = (unit: string) => Number(new RegExp(`(\\d+(?:\\.\\d+)?)${unit}`).exec(span)?.[1] ?? 0);
    return Math.round((part('h') * 3600 + part('m') * 60 + part('s')) * 1000);
  }

  /**
   * True when trying again soon could work: a per-minute rate limit, capacity, a server fault, a network
   * failure. A spent daily quota or prepaid balance is not that, although it too answers 429 or 402. The daily
   * limit of the free tier was seen (2026-12-24) to say so only in its message: "limit: 5 requests per day on
   * Free Tier. Please retry in 1h51m45s".
   */
  get retryable(): boolean {
    if (this.code !== undefined && NOT_WORTH_RETRYING.has(this.code)) return false;
    if (/\bper day\b/i.test(this.message)) return false;
    if ((this.retryAfterMs ?? 0) > LONGEST_WORTH_WAITING_MS) return false;
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface LiveEndpoint {
  apiKey: string;
  /** Default `https://generativelanguage.googleapis.com`. Tests point this at the mock server. */
  baseUrl?: string;
  apiVersion?: string;
  /** An HTTP proxy URL. Default: the `HTTPS_PROXY` environment variable, for `https:` base URLs only. */
  proxy?: string | null;
  timeoutMs?: number;
}

/** The proxy agent for a base URL, or undefined for a direct connection. */
export function agentFor(endpoint: LiveEndpoint): HttpsProxyAgent<string> | undefined {
  const base = endpoint.baseUrl ?? LIVE_BASE_URL;
  if (!base.startsWith('https:')) return undefined;
  const proxy =
    endpoint.proxy === undefined
      ? (process.env['HTTPS_PROXY'] ?? process.env['https_proxy'])
      : endpoint.proxy;
  return proxy ? new HttpsProxyAgent(proxy) : undefined;
}

/** `POST /v1beta/interactions`: create a live interaction. Resolves with its id. */
export async function createInteraction(
  endpoint: LiveEndpoint,
  body: CreateInteractionBody,
): Promise<string> {
  const response = await postJson(endpoint, 'interactions', body);
  const id = isRecord(response) ? response['id'] : undefined;
  if (typeof id !== 'string' || id === '') {
    throw new LiveApiError('The API created an interaction but returned no id', 200);
  }
  return id;
}

/** `POST /v1beta/interactions/{id}/auth_tokens`: a short-lived token a browser can connect with. */
export async function createAuthToken(
  endpoint: LiveEndpoint,
  interactionId: string,
  expireTime?: Date,
): Promise<{ authToken: string; expiresAt: string | undefined }> {
  const response = await postJson(
    endpoint,
    `interactions/${encodeURIComponent(interactionId)}/auth_tokens`,
    expireTime ? { expire_time: expireTime.toISOString() } : {},
  );
  const token = isRecord(response) ? response['auth_token'] : undefined;
  if (typeof token !== 'string') throw new LiveApiError('The API returned no auth_token', 200);
  const expiresAt =
    isRecord(response) && typeof response['expires_at'] === 'string' ? response['expires_at'] : undefined;
  return { authToken: token, expiresAt };
}

/**
 * `GET /v1beta/models/{model}`: the model's public description. Costs nothing and creates nothing, which makes
 * it the way to check a key and that the model is offered to it before a service.
 */
export async function getModel(endpoint: LiveEndpoint, model: string): Promise<Record<string, unknown>> {
  const response = await requestJson(endpoint, 'GET', `models/${encodeURIComponent(model)}`, undefined);
  return isRecord(response) ? response : {};
}

function postJson(endpoint: LiveEndpoint, path: string, body: unknown): Promise<unknown> {
  return requestJson(endpoint, 'POST', path, body);
}

function requestJson(
  endpoint: LiveEndpoint,
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
): Promise<unknown> {
  const base = (endpoint.baseUrl ?? LIVE_BASE_URL).replace(/\/+$/, '');
  const url = new URL(`${base}/${endpoint.apiVersion ?? LIVE_API_VERSION}/${path}`);
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const lib = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const request = lib.request(
      url,
      {
        method,
        agent: agentFor(endpoint),
        headers: {
          'x-goog-api-key': endpoint.apiKey,
          'content-type': 'application/json',
          'content-length': payload.length,
        },
        timeout: endpoint.timeoutMs ?? 20_000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', (error) =>
          reject(new LiveApiError(`Reading the API response failed: ${error.message}`, 0)),
        );
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = response.statusCode ?? 0;
          let parsed: unknown;
          try {
            parsed = text === '' ? {} : JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          if (status >= 200 && status < 300 && parsed !== undefined) {
            resolve(parsed);
            return;
          }
          // Two shapes are handled. Documented for the Interactions API: `{error: {code: "snake_case",
          // message}}`. Observed live on 2026-12-24 for a bad or missing key, which is turned away before the
          // API: Google's general envelope `{error: {code: 400, message, status: "INVALID_ARGUMENT"}}`, wrapped
          // in a one-element array.
          const envelope = Array.isArray(parsed) ? parsed[0] : parsed;
          const error = isRecord(envelope) && isRecord(envelope['error']) ? envelope['error'] : undefined;
          const message =
            typeof error?.['message'] === 'string' ? error['message'] : text.slice(0, 300) || 'no body';
          const code =
            typeof error?.['code'] === 'string'
              ? error['code']
              : typeof error?.['status'] === 'string'
                ? error['status']
                : undefined;
          reject(new LiveApiError(`${url.pathname} answered ${status}: ${message}`, status, code));
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('timed out')));
    request.on('error', (error) =>
      reject(new LiveApiError(`${url.pathname} could not be reached: ${error.message}`, 0)),
    );
    request.end(payload);
  });
}
