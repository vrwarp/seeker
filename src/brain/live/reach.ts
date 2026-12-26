/**
 * Can a WebSocket reach the Live API from here?
 *
 * The REST half of the API working says nothing about this. A proxy that inspects traffic, a corporate firewall
 * or a credential-injecting gateway may pass ordinary requests and quietly drop the `Upgrade` from a WebSocket
 * handshake; Google then sees a plain request for the live endpoint and answers 404, "Live interactions are only
 * supported over WebSocket". (Observed on 2026-12-24 in exactly that situation.)
 *
 * `probeLiveSocket` opens the socket and closes it again without sending anything: no interaction is created,
 * attached to or billed.
 */

import type http from 'node:http';
import WebSocket from 'ws';
import { agentFor, LiveApiError, type LiveEndpoint } from './http.ts';
import { isRecord, LIVE_API_REVISION, liveSocketUrl } from './protocol.ts';

/** What Google says when the request for the live endpoint arrives without its WebSocket upgrade. */
const NOT_A_WEBSOCKET = /only supported over WebSocket/i;

/**
 * The error for a handshake the server answered with an HTTP status instead of switching protocols. `body` is
 * what came with it, when anything did.
 */
export function upgradeRefusal(status: number, body: string): LiveApiError {
  let message = '';
  let code: string | undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    const envelope: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
    const error = isRecord(envelope) && isRecord(envelope['error']) ? envelope['error'] : undefined;
    if (typeof error?.['message'] === 'string') message = error['message'];
    if (typeof error?.['code'] === 'string') code = error['code'];
    else if (typeof error?.['status'] === 'string') code = error['status'];
  } catch {
    message = body.trim().slice(0, 200);
  }
  const said = message ? `: ${message}` : '';
  const hint = NOT_A_WEBSOCKET.test(message)
    ? ' The request reached Google without its WebSocket upgrade, so something on the way (a proxy or a ' +
      'gateway that inspects traffic) does not pass WebSockets. The key and the REST calls can be fine and ' +
      'this still fail; run Seeker where it has a direct connection.'
    : '';
  return new LiveApiError(
    `The Live API refused the WebSocket upgrade with HTTP ${status}${said}${hint}`,
    status,
    code,
  );
}

/** Read up to a few kilobytes of a refused handshake's body, then call back. */
export function readRefusal(response: http.IncomingMessage, done: (error: LiveApiError) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done(upgradeRefusal(response.statusCode ?? 0, Buffer.concat(chunks).toString('utf8')));
  };
  response.on('data', (chunk: Buffer) => {
    if (size < 4096) chunks.push(chunk);
    size += chunk.length;
  });
  response.on('end', finish);
  response.on('error', finish);
  response.on('close', finish);
}

/**
 * Open a WebSocket to the live endpoint and close it again. Resolves when the server switched protocols;
 * rejects with what it said otherwise.
 */
export function probeLiveSocket(endpoint: LiveEndpoint, timeoutMs = 10_000): Promise<void> {
  const url = liveSocketUrl(
    endpoint.baseUrl ?? 'https://generativelanguage.googleapis.com',
    endpoint.apiVersion,
  );
  return new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url, {
      agent: agentFor(endpoint),
      headers: { 'x-goog-api-key': endpoint.apiKey, 'api-revision': LIVE_API_REVISION },
      handshakeTimeout: timeoutMs,
    });
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      settle(new LiveApiError('The Live API did not answer the WebSocket handshake in time', 0));
      socket.terminate();
    }, timeoutMs);
    socket.on('open', () => {
      settle();
      socket.close(1000);
    });
    socket.on('unexpected-response', (_request, response) => {
      readRefusal(response, (error) => {
        settle(error);
        socket.terminate();
      });
    });
    socket.on('error', (error) => {
      settle(new LiveApiError(`The Live API WebSocket could not be opened: ${error.message}`, 0));
    });
  });
}
