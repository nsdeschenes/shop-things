import {once} from 'node:events';
import {createServer} from 'node:http';
import {text} from 'node:stream/consumers';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';

export type Signal = {
  body?: string;
  environment?: string;
  name?: string;
  trace_id?: string;
  span_id?: string;
  parent_span_id?: string;
  start_timestamp?: number;
  end_timestamp?: number;
  status?: string;
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  attributes?: Record<string, {value: unknown}>;
};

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

  function signals(type: string, process?: string, start = 0): Signal[] {
    return envelopes.slice(start).flatMap(envelope => {
      const lines = envelope.trim().split('\n');
      const found: Signal[] = [];
      for (let index = 1; index + 1 < lines.length; index += 2) {
        if (JSON.parse(lines[index]!).type !== type) {
          continue;
        }

        const payload = JSON.parse(lines[index + 1]!);
        const items: Signal[] = payload.items ?? [payload];
        found.push(
          ...items.filter(
            item =>
              process === undefined ||
              item.tags?.process === process ||
              item.attributes?.process?.value === process
          )
        );
      }

      return found;
    });
  }

  return {
    server,
    listen,
    envelopes,
    destinations,
    signals,
    pendingEnvelopes: () => pending,
  };
}
