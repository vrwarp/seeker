import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveApiError } from './http.ts';
import { MockLiveServer } from './mock-server.ts';
import { probeLiveSocket, upgradeRefusal } from './reach.ts';

let server: MockLiveServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

describe('probeLiveSocket', () => {
  it('resolves when a WebSocket reaches the live endpoint, and touches no interaction', async () => {
    server = await MockLiveServer.start({ statusIntervalMs: 0 });
    await expect(probeLiveSocket({ apiKey: 'test-key', baseUrl: server.baseUrl })).resolves.toBeUndefined();
    expect(server.interactions.size).toBe(0);
    expect(server.requests).toEqual([]);
    expect(server.revisions).toEqual(['2026-05-20']);
  });

  it('says so when the upgrade never reaches the API, in the words the API used', async () => {
    server = await MockLiveServer.start({ statusIntervalMs: 0, webSockets: false });
    const error = (await probeLiveSocket({ apiKey: 'test-key', baseUrl: server.baseUrl }).catch(
      (caught: unknown) => caught,
    )) as LiveApiError;
    expect(error).toBeInstanceOf(LiveApiError);
    expect(error).toMatchObject({ status: 404, code: 'not_found', retryable: false });
    expect(error.message).toBe(
      'The Live API refused the WebSocket upgrade with HTTP 404: Live interactions are only supported over ' +
        'WebSocket on v1alpha and v1beta. The request reached Google without its WebSocket upgrade, so ' +
        'something on the way (a proxy or a gateway that inspects traffic) does not pass WebSockets. The key ' +
        'and the REST calls can be fine and this still fail; run Seeker where it has a direct connection.',
    );
  });

  it('rejects when nothing is listening, and when nothing answers in time', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(probeLiveSocket({ apiKey: 'k', baseUrl: `http://127.0.0.1:${port}` })).rejects.toThrow(
      /could not be opened/,
    );

    // A server that accepts the connection and never answers the handshake.
    const silent = createServer();
    const held: Duplex[] = [];
    silent.on('upgrade', (_request, socket) => held.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address() as AddressInfo;
    try {
      await expect(
        probeLiveSocket({ apiKey: 'k', baseUrl: `http://127.0.0.1:${address.port}` }, 150),
      ).rejects.toThrow(/in time|could not be opened/);
    } finally {
      for (const socket of held) socket.destroy();
      silent.closeAllConnections();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });
});

describe('upgradeRefusal', () => {
  it('reads the documented error shape, the general one, and the one wrapped in an array', () => {
    expect(
      upgradeRefusal(403, '{"error":{"code":"permission_denied","message":"No access."}}'),
    ).toMatchObject({
      status: 403,
      code: 'permission_denied',
      message: 'The Live API refused the WebSocket upgrade with HTTP 403: No access.',
    });
    expect(
      upgradeRefusal(
        400,
        '[{"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT"}}]',
      ),
    ).toMatchObject({ status: 400, code: 'INVALID_ARGUMENT' });
  });

  it('makes do with a body that is not JSON, or with none', () => {
    expect(upgradeRefusal(502, '<html>Bad Gateway</html>').message).toBe(
      'The Live API refused the WebSocket upgrade with HTTP 502: <html>Bad Gateway</html>',
    );
    expect(upgradeRefusal(503, '').message).toBe('The Live API refused the WebSocket upgrade with HTTP 503');
    expect(upgradeRefusal(503, '').retryable).toBe(true);
  });
});
