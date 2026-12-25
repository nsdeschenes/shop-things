import {once} from 'node:events';
import {createConnection} from 'node:net';
import {gzipSync} from 'node:zlib';

import {expect, test} from 'vitest';

import {createTelemetryCollector} from '../../acceptance/telemetryCollector.ts';

test.each(['identity', 'gzip'])(
  'discards interrupted %s telemetry uploads and drains the collector',
  async encoding => {
    const {server, listen, pendingEnvelopes, envelopes, destinations} =
      createTelemetryCollector();
    const {port} = await listen();
    const socket = createConnection(port, '127.0.0.1');
    try {
      const received = once(server, 'request');
      const body = encoding === 'gzip' ? gzipSync('partial') : Buffer.from('partial');
      socket.write(
        'POST /interrupted HTTP/1.1\r\nHost: localhost\r\n' +
          `Content-Encoding: ${encoding}\r\nContent-Length: ${body.length}\r\n\r\n`
      );
      socket.write(body.subarray(0, -1));
      await received;
      expect(pendingEnvelopes()).toBe(1);
      socket.destroy();
      await expect.poll(pendingEnvelopes).toBe(0);
      expect(envelopes).toEqual([]);
      expect(destinations).toEqual([]);

      const response = await fetch(`http://127.0.0.1:${port}/complete`, {
        method: 'POST',
        headers: {'Content-Encoding': encoding},
        body: encoding === 'gzip' ? gzipSync('complete') : 'complete',
      });
      expect(await response.text()).toBe('{}');
      expect(envelopes).toEqual(['complete']);
      expect(destinations).toEqual(['/complete']);
      expect(pendingEnvelopes()).toBe(0);
    } finally {
      socket.destroy();
      await server[Symbol.asyncDispose]();
    }
  }
);
