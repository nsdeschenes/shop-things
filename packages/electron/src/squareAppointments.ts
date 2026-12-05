import {randomUUID} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import {mkdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';

import type {
  ActionResults,
  SquareAppointment,
  SquareAppointmentsRange,
} from '@shop-things/contract';
import {Schema, Semaphore} from 'effect';

import {native, runBoundary} from './effectBoundary.js';

export interface SquareSafeStorage {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

function optionalNullable<S extends Schema.Constraint>(schema: S) {
  return Schema.optionalKey(Schema.NullOr(schema));
}

const optionalString = optionalNullable(Schema.String);
const minutes = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const segment = Schema.Struct({
  duration_minutes: minutes,
  intermission_minutes: optionalNullable(minutes),
  service_variation_id: optionalString,
});
const booking = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  start_at: Schema.String,
  customer_id: optionalString,
  appointment_segments: optionalNullable(Schema.Array(segment)),
  transition_time_minutes: optionalNullable(minutes),
});
const bookingsResponse = Schema.Struct({
  bookings: Schema.optionalKey(Schema.Array(booking)),
  cursor: optionalString,
});
const customer = Schema.Struct({
  given_name: optionalString,
  family_name: optionalString,
  company_name: optionalString,
  email_address: optionalString,
});
const customersResponse = Schema.Struct({
  responses: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({customer: Schema.optionalKey(customer)}))
  ),
});
const catalogObject = Schema.Struct({
  id: Schema.String,
  item_data: optionalNullable(Schema.Struct({name: optionalString})),
  item_variation_data: optionalNullable(
    Schema.Struct({name: optionalString, item_id: optionalString})
  ),
});
const catalogResponse = Schema.Struct({
  objects: Schema.optionalKey(Schema.Array(catalogObject)),
  related_objects: Schema.optionalKey(Schema.Array(catalogObject)),
});
const upstreamErrors = Schema.Struct({
  errors: Schema.optionalKey(Schema.Array(Schema.Struct({code: Schema.String}))),
});
type Booking = typeof booking.Type;
type Customer = typeof customer.Type;
type CatalogObject = typeof catalogObject.Type;

class SquareFailure extends Error {
  constructor(
    readonly code: 'UNAUTHORIZED' | 'VALIDATION' | 'INTERNAL',
    message: string
  ) {
    super(message);
  }
}

const whitespace = /\s/;
const inactiveBookingStatuses = new Set([
  'CANCELLED_BY_CUSTOMER',
  'CANCELLED_BY_SELLER',
  'DECLINED',
]);
const unauthorizedResponses = new Map([
  [401, 'Square rejected the access token. Reconnect with a valid production token.'],
  [
    403,
    'Square access is missing permissions. Enable appointments, customers, and catalog read access.',
  ],
]);

function bookingName(customer: Customer | undefined) {
  const fullName = [customer?.given_name, customer?.family_name]
    .filter(Boolean)
    .join(' ')
    .trim();
  return fullName || customer?.company_name || 'Unknown customer';
}

function bookingServices(
  segments: readonly (typeof segment.Type)[],
  services: ReadonlyMap<string, string>
): string {
  const labels = segments.map(
    value =>
      (value.service_variation_id
        ? services.get(value.service_variation_id)
        : undefined) ?? 'Appointment'
  );
  return [...new Set(labels)].join(', ') || 'Appointment';
}

function projectBooking(
  booking: Booking,
  customers: ReadonlyMap<string, Customer>,
  services: ReadonlyMap<string, string>
): SquareAppointment {
  const customer = booking.customer_id ? customers.get(booking.customer_id) : undefined;
  const segments = booking.appointment_segments ?? [];
  const duration = segments.reduce(
    (total, value) => total + value.duration_minutes + (value.intermission_minutes ?? 0),
    0
  );
  const appointment: SquareAppointment = {
    id: booking.id,
    startAt: new Date(booking.start_at).toISOString(),
    durationMinutes: segments.length ? duration : null,
    name: bookingName(customer),
    service: bookingServices(segments, services),
  };
  if (booking.transition_time_minutes) {
    appointment.transitionMinutes = booking.transition_time_minutes;
  }

  if (customer?.email_address) {
    appointment.customerEmail = customer.email_address;
  }

  return appointment;
}

function serviceLabel(value: CatalogObject, objects: ReadonlyMap<string, CatalogObject>) {
  const variation = value.item_variation_data;
  const item = variation?.item_id
    ? objects.get(variation.item_id)?.item_data?.name
    : undefined;
  return [...new Set([item, variation?.name].filter(Boolean))].join(' / ');
}

function unavailable() {
  return new SquareFailure(
    'INTERNAL',
    'Square is unavailable. Check your connection and try again.'
  );
}

function isActiveBookingInRange(
  booking: Booking,
  startAt: number,
  endAt: number
): boolean {
  const start = Date.parse(booking.start_at);
  if (!Number.isFinite(start)) {
    throw unavailable();
  }

  return (
    !inactiveBookingStatuses.has(booking.status) && start >= startAt && start < endAt
  );
}

function storageUnavailable() {
  return new SquareFailure(
    'INTERNAL',
    'Secure storage is unavailable. Unlock or enable your system keychain, then restart the app.'
  );
}

export class SquareAppointments {
  #accessToken: string | null = null;
  #loadFailed = false;
  private readonly writes = Semaphore.makeUnsafe(1);

  constructor(
    private readonly settingsPath: string,
    private readonly storage: SquareSafeStorage,
    private readonly request: typeof fetch = fetch
  ) {
    try {
      if (statSync(settingsPath).size > 32768) {
        throw storageUnavailable();
      }

      this.requireSecureStorage();
      this.#accessToken = storage.decryptString(readFileSync(settingsPath));
      if (!this.#accessToken || whitespace.test(this.#accessToken)) {
        throw storageUnavailable();
      }
    } catch (error) {
      this.#accessToken = null;
      this.#loadFailed = !(
        error instanceof Error &&
        'code' in error &&
        error.code === 'ENOENT'
      );
    }
  }

  async status(): Promise<ActionResults['square.status']> {
    return this.result(async () => {
      if (this.#loadFailed) {
        throw new SquareFailure(
          'INTERNAL',
          'The saved Square connection could not be unlocked. Reconnect Square or clear the connection.'
        );
      }

      return {configured: this.#accessToken !== null};
    });
  }

  async save({
    accessToken,
  }: {
    accessToken: string | null;
  }): Promise<ActionResults['square.save']> {
    return this.result(() =>
      runBoundary(
        this.writes.withPermit(
          native(async () => {
            if (accessToken === null) {
              await rm(this.settingsPath, {force: true});
              this.#accessToken = null;
              this.#loadFailed = false;
              return {configured: false};
            }

            this.requireSecureStorage();
            const now = new Date();
            await this.bookingsPage(accessToken, {
              startAt: now.toISOString(),
              endAt: new Date(now.getTime() + 86400000).toISOString(),
            });
            const encrypted = this.storage.encryptString(accessToken);
            await mkdir(dirname(this.settingsPath), {recursive: true});
            const temporary = `${this.settingsPath}.${randomUUID()}.tmp`;
            try {
              await writeFile(temporary, encrypted, {flag: 'wx', mode: 0o600});
              await rename(temporary, this.settingsPath);
              this.#accessToken = accessToken;
              this.#loadFailed = false;
            } finally {
              await rm(temporary, {force: true}).catch(() => {});
            }

            return {configured: true};
          })
        )
      )
    );
  }

  async listAppointments(
    range: SquareAppointmentsRange
  ): Promise<ActionResults['square.listAppointments']> {
    return this.result(async () => {
      const accessToken = this.#accessToken;
      if (!accessToken) {
        throw new SquareFailure(
          'UNAUTHORIZED',
          'Connect Square in Settings to load appointments.'
        );
      }

      this.requireSecureStorage();
      const values = await this.bookings(accessToken, range);
      const customerIds = [
        ...new Set(
          values.flatMap(value => (value.customer_id ? [value.customer_id] : []))
        ),
      ];
      const serviceIds = [
        ...new Set(
          values.flatMap(value =>
            (value.appointment_segments ?? []).flatMap(value =>
              value.service_variation_id ? [value.service_variation_id] : []
            )
          )
        ),
      ];
      const [customers, services] = await Promise.all([
        this.customers(accessToken, customerIds),
        this.services(accessToken, serviceIds),
      ]);
      return values
        .map(value => projectBooking(value, customers, services))
        .sort(
          (left, right) =>
            left.startAt.localeCompare(right.startAt) || left.id.localeCompare(right.id)
        );
    });
  }

  private requireSecureStorage() {
    if (
      !this.storage.isEncryptionAvailable() ||
      this.storage.getSelectedStorageBackend?.() === 'basic_text'
    ) {
      throw storageUnavailable();
    }
  }

  private async result<T>(operation: () => Promise<T>): Promise<
    | {status: 'success'; value: T}
    | {
        status: 'error';
        error: {code: 'UNAUTHORIZED' | 'VALIDATION' | 'INTERNAL'; message: string};
      }
  > {
    try {
      return {status: 'success', value: await operation()};
    } catch (error) {
      const failure =
        error instanceof SquareFailure
          ? error
          : new SquareFailure(
              'INTERNAL',
              'The Square request could not be completed. Try again.'
            );
      return {status: 'error', error: {code: failure.code, message: failure.message}};
    }
  }

  private async api<S extends Schema.ConstraintDecoder<unknown, never>>(
    accessToken: string,
    path: string,
    schema: S,
    body?: unknown
  ): Promise<S['Type']> {
    try {
      const response = await this.request(`https://connect.squareup.com${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Square-Version': '2026-11-18',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      const unauthorized = unauthorizedResponses.get(response.status);
      if (unauthorized) {
        throw new SquareFailure('UNAUTHORIZED', unauthorized);
      }

      if (!response.ok) {
        throw unavailable();
      }

      const value: unknown = await response.json();
      if (Schema.decodeUnknownSync(upstreamErrors)(value).errors?.length) {
        throw unavailable();
      }

      return Schema.decodeUnknownSync(schema)(value);
    } catch (error) {
      throw error instanceof SquareFailure ? error : unavailable();
    }
  }

  private bookingsPage(
    accessToken: string,
    range: SquareAppointmentsRange,
    cursor?: string
  ) {
    const query = new URLSearchParams({
      start_at_min: range.startAt,
      start_at_max: range.endAt,
      limit: '100',
    });
    if (cursor) {
      query.set('cursor', cursor);
    }

    return this.api(accessToken, `/v2/bookings?${query.toString()}`, bookingsResponse);
  }

  private async bookings(accessToken: string, range: SquareAppointmentsRange) {
    const bookings = new Map<string, Booking>();
    const cursors = new Set<string>();
    const startAt = Date.parse(range.startAt);
    const endAt = Date.parse(range.endAt);
    let cursor: string | undefined;

    while (true) {
      const page = await this.bookingsPage(accessToken, range, cursor);
      for (const booking of page.bookings ?? []) {
        if (isActiveBookingInRange(booking, startAt, endAt)) {
          bookings.set(booking.id, booking);
        }
      }

      cursor = page.cursor || undefined;
      if (!cursor) {
        return [...bookings.values()];
      }

      if (cursors.has(cursor)) {
        throw unavailable();
      }

      cursors.add(cursor);
    }
  }

  private async customers(accessToken: string, ids: string[]) {
    const result = new Map<string, Customer>();
    for (let offset = 0; offset < ids.length; offset += 100) {
      const response = await this.api(
        accessToken,
        '/v2/customers/bulk-retrieve',
        customersResponse,
        {customer_ids: ids.slice(offset, offset + 100)}
      );
      for (const [id, value] of Object.entries(response.responses ?? {})) {
        if (value.customer) {
          result.set(id, value.customer);
        }
      }
    }

    return result;
  }

  private async services(accessToken: string, ids: string[]) {
    const result = new Map<string, string>();
    for (let offset = 0; offset < ids.length; offset += 100) {
      const response = await this.api(
        accessToken,
        '/v2/catalog/batch-retrieve',
        catalogResponse,
        {object_ids: ids.slice(offset, offset + 100), include_related_objects: true}
      );
      const objects = new Map(
        [...(response.objects ?? []), ...(response.related_objects ?? [])].map(value => [
          value.id,
          value,
        ])
      );
      for (const value of response.objects ?? []) {
        const name = serviceLabel(value, objects);
        if (name) {
          result.set(value.id, name);
        }
      }
    }

    return result;
  }
}
