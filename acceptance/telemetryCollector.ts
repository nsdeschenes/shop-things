import {once} from 'node:events';
import {createServer} from 'node:http';
import {text} from 'node:stream/consumers';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';

export function createTelemetryCollector() {
  const envelopes: string[] = [];
  let pending = 0;
  const destinations: string[] = [];
  const server = createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', '*');
    if (request.method === 'OPTIONS') {
      response.end();
      return;
    }

    pending += 1;
    const body =
      request.headers['content-encoding'] === 'gzip'
        ? pipeline(request, createGunzip(), text)
        : text(request);
    void body
      .then(
        value => {
          envelopes.push(value);
          destinations.push(request.url ?? '');
          response.end('{}');
        },
        () => {
          response.writeHead(400).end();
        }
      )
      .finally(() => {
        pending -= 1;
      });
  });

  async function listen() {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Collector did not bind.');
    }

    return address;
  }

  return {
    server,
    listen,
    envelopes,
    destinations,
    pendingEnvelopes: () => pending,
  };
}
