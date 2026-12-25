import {mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inspect} from 'node:util';

import {expect, test, vi} from 'vitest';

import {SquareAppointments} from '../src/squareAppointments.js';
import type {SquareSafeStorage} from '../src/squareAppointments.js';

const range = {startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-02T00:00:00.000Z'};
const token = 'PRIVATE_SQUARE_ACCESS_TOKEN';
const storage: SquareSafeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: value => Buffer.from(Buffer.from(value).map(byte => byte ^ 255)),
  decryptString: value => value.map(byte => byte ^ 255).toString(),
};
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {status});
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'shop-square-'));
  const path = join(directory, 'square.enc');
  const request = vi.fn<typeof fetch>().mockImplementation(async () => json({}));
  return {
    directory,
    path,
    request,
    square: new SquareAppointments(path, storage, request),
    close: () => rm(directory, {recursive: true, force: true}),
  };
}

test('validates before encrypted replacement, restores after restart, and clears idempotently', async () => {
  const f = await fixture();
  try {
    expect(await f.square.status()).toEqual({
      status: 'success',
      value: {configured: false},
    });
    expect(await f.square.save({accessToken: token})).toEqual({
      status: 'success',
      value: {configured: true},
    });
    const persisted = await readFile(f.path);
    expect(persisted).toEqual(storage.encryptString(token));
    expect(persisted.toString()).not.toContain(token);
    expect(JSON.stringify(f.square)).not.toContain(token);
    expect(inspect(f.square)).not.toContain(token);
    expect((await stat(f.path)).mode & 0o777).toBe(0o600);
    const restarted = new SquareAppointments(f.path, storage, f.request);
    expect(await restarted.status()).toEqual({
      status: 'success',
      value: {configured: true},
    });
    f.request.mockResolvedValueOnce(
      json({errors: [{code: 'UNAUTHORIZED', detail: token}]}, 401)
    );
    expect(await restarted.save({accessToken: 'INVALID_TOKEN'})).toEqual({
      status: 'error',
      error: {
        code: 'UNAUTHORIZED',
        message:
          'Square rejected the access token. Reconnect with a valid production token.',
      },
    });
    expect(f.request.mock.lastCall?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer INVALID_TOKEN',
    });
    expect(await readFile(f.path)).toEqual(persisted);
    expect(await restarted.status()).toEqual({
      status: 'success',
      value: {configured: true},
    });
    expect(await restarted.listAppointments(range)).toEqual({
      status: 'success',
      value: [],
    });
    expect(f.request.mock.lastCall?.[1]?.headers).toMatchObject({
      Authorization: `Bearer ${token}`,
    });
    expect(await restarted.save({accessToken: null})).toEqual({
      status: 'success',
      value: {configured: false},
    });
    expect(await restarted.save({accessToken: null})).toEqual({
      status: 'success',
      value: {configured: false},
    });
    expect(await readdir(f.directory)).toEqual([]);
    expect(await new SquareAppointments(f.path, storage, f.request).status()).toEqual({
      status: 'success',
      value: {configured: false},
    });
  } finally {
    await f.close();
  }
});

test.each([
  {...storage, isEncryptionAvailable: () => false},
  {...storage, getSelectedStorageBackend: () => 'basic_text'},
])(
  'refuses insecure credential storage and lets the owner clear an unreadable saved connection',
  async unsafeStorage => {
    const f = await fixture();
    try {
      const square = new SquareAppointments(f.path, unsafeStorage, f.request);
      expect(await square.save({accessToken: token})).toEqual({
        status: 'error',
        error: {
          code: 'INTERNAL',
          message:
            'Secure storage is unavailable. Unlock or enable your system keychain, then restart the app.',
        },
      });
      expect(await readdir(f.directory)).toEqual([]);
      await writeFile(f.path, storage.encryptString(token));
      const restarted = new SquareAppointments(f.path, unsafeStorage, f.request);
      expect(await restarted.status()).toEqual({
        status: 'error',
        error: {
          code: 'INTERNAL',
          message:
            'The saved Square connection could not be unlocked. Reconnect Square or clear the connection.',
        },
      });
      const cleared = {status: 'success', value: {configured: false}};
      expect(await restarted.save({accessToken: null})).toEqual(cleared);
      expect(await restarted.status()).toEqual(cleared);
      await expect(stat(f.path)).rejects.toMatchObject({code: 'ENOENT'});
      expect(
        await new SquareAppointments(f.path, unsafeStorage, f.request).status()
      ).toEqual(cleared);
    } finally {
      await f.close();
    }
  }
);

test('a failed atomic replacement retains the previous live credential and removes temporary files', async () => {
  const f = await fixture();
  try {
    await f.square.save({accessToken: token});
    await rm(f.path);
    await mkdir(f.path);
    expect(await f.square.save({accessToken: 'REPLACEMENT_TOKEN'})).toEqual({
      status: 'error',
      error: {
        code: 'INTERNAL',
        message: 'The Square request could not be completed. Try again.',
      },
    });
    expect(await f.square.status()).toEqual({
      status: 'success',
      value: {configured: true},
    });
    expect(await readdir(f.directory)).toEqual(['square.enc']);
    f.request.mockImplementation(async (_url, init) => {
      expect(init?.headers).toMatchObject({Authorization: `Bearer ${token}`});
      return json({});
    });
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'success',
      value: [],
    });
  } finally {
    await f.close();
  }
});

test('paginates, applies the exclusive local window, enriches deduplicated IDs, and keeps missing records', async () => {
  const f = await fixture();
  try {
    await f.square.save({accessToken: token});
    const firstBooking = {
      id: 'first',
      status: 'ACCEPTED',
      start_at: '2026-12-01T10:00:00Z',
      customer_id: 'customer-1',
      transition_time_minutes: 5,
      appointment_segments: [
        {
          duration_minutes: 30,
          intermission_minutes: 5,
          service_variation_id: 'variation-1',
        },
        {duration_minutes: 15, service_variation_id: 'variation-1'},
      ],
    };
    const requests: {url: URL; redirect: unknown; body: unknown}[] = [];
    f.request.mockImplementation(async (input, init) => {
      if (typeof input !== 'string') {
        throw new Error('Expected URL string.');
      }

      const url = new URL(input);
      requests.push({
        url,
        redirect: init?.redirect,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (url.pathname === '/v2/bookings') {
        if (!url.searchParams.has('cursor')) {
          return json({
            bookings: [
              firstBooking,
              {...firstBooking, id: 'cancelled', status: 'CANCELLED_BY_SELLER'},
            ],
            cursor: 'page-2',
          });
        }

        return json({
          bookings: [
            {
              ...firstBooking,
              id: 'second',
              start_at: '2026-12-01T11:00:00Z',
              customer_id: 'customer-2',
              appointment_segments: [
                {duration_minutes: 20, service_variation_id: 'variation-2'},
              ],
            },
            {
              ...firstBooking,
              id: 'no-metadata',
              start_at: '2026-12-01T12:00:00Z',
              customer_id: null,
              appointment_segments: null,
              transition_time_minutes: null,
            },
            {...firstBooking, id: 'declined', status: 'DECLINED'},
            {...firstBooking, id: 'customer-cancelled', status: 'CANCELLED_BY_CUSTOMER'},
            {...firstBooking, id: 'outside-end', start_at: range.endAt},
            {...firstBooking, id: 'outside-start', start_at: '2026-11-30T23:59:59Z'},
          ],
        });
      }

      if (url.pathname === '/v2/customers/bulk-retrieve') {
        return json({
          responses: {
            'customer-1': {
              customer: {
                given_name: 'Ada',
                family_name: 'Lovelace',
                email_address: 'ada@example.com',
                note: 'PRIVATE_NOTE',
              },
            },
            'customer-2': {
              customer: {given_name: 'Grace', family_name: null, email_address: null},
            },
          },
        });
      }

      return json({
        objects: [
          {
            id: 'variation-1',
            item_variation_data: {item_id: 'service-1', name: 'Regular'},
          },
          {
            id: 'variation-2',
            item_variation_data: {item_id: 'service-1', name: 'Extended'},
          },
        ],
        related_objects: [{id: 'service-1', item_data: {name: 'Consultation'}}],
      });
    });
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'success',
      value: [
        {
          id: 'first',
          startAt: '2026-12-01T10:00:00.000Z',
          durationMinutes: 50,
          transitionMinutes: 5,
          name: 'Ada Lovelace',
          service: 'Consultation / Regular',
          customerEmail: 'ada@example.com',
        },
        {
          id: 'second',
          startAt: '2026-12-01T11:00:00.000Z',
          durationMinutes: 20,
          transitionMinutes: 5,
          name: 'Grace',
          service: 'Consultation / Extended',
        },
        {
          id: 'no-metadata',
          startAt: '2026-12-01T12:00:00.000Z',
          durationMinutes: null,
          name: 'Unknown customer',
          service: 'Appointment',
        },
      ],
    });
    expect(
      requests.map(value => ({origin: value.url.origin, redirect: value.redirect}))
    ).toEqual(
      Array.from({length: 4}, () => ({
        origin: 'https://connect.squareup.com',
        redirect: 'error',
      }))
    );
    expect(
      requests
        .filter(value => value.url.pathname === '/v2/bookings')
        .map(value => Object.fromEntries(value.url.searchParams))
    ).toEqual([
      {start_at_min: range.startAt, start_at_max: range.endAt, limit: '100'},
      {
        start_at_min: range.startAt,
        start_at_max: range.endAt,
        limit: '100',
        cursor: 'page-2',
      },
    ]);
    expect(
      requests
        .filter(value => value.body !== undefined)
        .map(value => ({path: value.url.pathname, body: value.body}))
    ).toEqual([
      {
        path: '/v2/customers/bulk-retrieve',
        body: {customer_ids: ['customer-1', 'customer-2']},
      },
      {
        path: '/v2/catalog/batch-retrieve',
        body: {
          object_ids: ['variation-1', 'variation-2'],
          include_related_objects: true,
        },
      },
    ]);
  } finally {
    await f.close();
  }
});

test('sanitizes transport, permissions, malformed responses, and repeated pagination failures', async () => {
  const f = await fixture();
  try {
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'error',
      error: {
        code: 'UNAUTHORIZED',
        message: 'Connect Square in Settings to load appointments.',
      },
    });
    await f.square.save({accessToken: token});
    f.request.mockResolvedValueOnce(json({detail: token}, 403));
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'error',
      error: {
        code: 'UNAUTHORIZED',
        message:
          'Square access is missing permissions. Enable appointments, customers, and catalog read access.',
      },
    });
    for (const response of [
      json({detail: token}, 500),
      json({bookings: [{id: token}]}),
      json({errors: [{code: 'SECRET_UPSTREAM_ERROR', detail: token}]}),
    ]) {
      f.request.mockResolvedValueOnce(response);
      expect(await f.square.listAppointments(range)).toEqual({
        status: 'error',
        error: {
          code: 'INTERNAL',
          message: 'Square is unavailable. Check your connection and try again.',
        },
      });
    }

    f.request.mockRejectedValueOnce(new Error(`network request with ${token} failed`));
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'error',
      error: {
        code: 'INTERNAL',
        message: 'Square is unavailable. Check your connection and try again.',
      },
    });
    const beforePagination = f.request.mock.calls.length;
    f.request
      .mockResolvedValueOnce(json({cursor: 'same-page'}))
      .mockResolvedValueOnce(json({cursor: 'same-page'}));
    expect(await f.square.listAppointments(range)).toEqual({
      status: 'error',
      error: {
        code: 'INTERNAL',
        message: 'Square is unavailable. Check your connection and try again.',
      },
    });
    expect(f.request).toHaveBeenCalledTimes(beforePagination + 2);
  } finally {
    await f.close();
  }
});
