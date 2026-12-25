import type {ActionName, TelemetryEnvironment} from './index.js';
import {
  actions,
  customerSchema,
  createCustomerInputSchema,
  errorCodeSchema,
  telemetryEnvironmentSchema,
} from './schemas.js';

const operationNames = new Set([
  ...Object.keys(actions),
  'application.startup',
  'application.shutdown',
  'application.reload',
  'database.query',
  'database.createDatabase',
  'database.openExistingDatabase',
  'database.listCustomers',
  'database.listImportCustomers',
  'database.nextCustomerNumber',
  'database.getCustomer',
  'database.createCustomer',
  'database.updateCustomer',
  'database.deleteCustomer',
  'database.importCustomerBatch',
  'database.backupDatabase',
  'import.read',
  'import.match',
  'export.write',
  'restore.copy',
  '/',
  '/settings',
  '/settings/database',
  '/settings/monitoring',
  '/customers',
  '/customers/$customerId',
  '/customers/import',
  '/customers/new',
]);
const spanId = /^[a-f0-9]{16}$/;
const actionLogTemplate = 'Application action %s completed';
const homeUsername =
  /^((?:file:\/\/)?(?:\/(?:home|Users)\/|\/?[A-Za-z]:\/Users\/))[^/]+(?=\/|$)/i;
const codeUrl = /^(?:https?|file|blob):/i;
const urlQueryFragment = /[?#].*$/;
const privateUrlAttribute = /^url\.(?:full|path|query|fragment)(?:\.|$)/;
const privateVitalAttribute =
  /^(?:browser\.web_vital\.[^.]+|lcp)\.(?:url|element|selector|target|id|source(?:\..*)?)$/;

export const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
  graphQL: {document: false, variables: false},
  genAI: {inputs: false, outputs: false},
} as const;

export function safeOperation(value: unknown): string {
  return typeof value === 'string' && operationNames.has(value)
    ? value
    : 'application.operation';
}

type AttributeValue = string | number | boolean;
type AttributeParser = (value: unknown) => AttributeValue | undefined;

function schemaAttribute(schema: {
  safeParse(value: unknown): {success: true; data: AttributeValue} | {success: false};
}): AttributeParser {
  return value => {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  };
}

function allowedStringAttribute(...allowed: string[]): AttributeParser {
  return value => {
    const text = String(value);
    return allowed.includes(text) ? text : undefined;
  };
}

const customerAttributeNames = [
  'customerNumber',
  'stock',
  'previousBalance',
  'balance',
  'donate',
] as const;

const attributeParsers = new Map<string, AttributeParser>([
  ['sentry.message.template', value => (value === actionLogTemplate ? value : undefined)],
  [
    'sentry.message.parameter.0',
    value =>
      typeof value === 'string' && Object.hasOwn(actions, value) ? value : undefined,
  ],
  ['sentry.environment', schemaAttribute(telemetryEnvironmentSchema)],
  [
    'sentry.trace.parent_span_id',
    value => (typeof value === 'string' && spanId.test(value) ? value : undefined),
  ],
  [
    'sentry.op',
    allowedStringAttribute(
      'application.phase',
      'application.client',
      'navigation',
      'pageload'
    ),
  ],
  ['action', safeOperation],
  ['operation', safeOperation],
  ['route', safeOperation],
  ['process', value => (value === 'main' || value === 'renderer' ? value : undefined)],
  ['outcome', allowedStringAttribute('success', 'cancelled', 'error')],
  ['code', schemaAttribute(errorCodeSchema)],
  [
    'sentry.timestamp.sequence',
    value =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
        ? value
        : undefined,
  ],
  [
    'duration_ms',
    value =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? value
        : undefined,
  ],
]);

for (const key of customerAttributeNames) {
  attributeParsers.set(key, schemaAttribute(customerSchema.shape[key]));
}

export function safeAttributes(
  attributes: Record<string, unknown> = {}
): Record<string, string | number | boolean> {
  const safe: Record<string, AttributeValue> = {};
  for (const [key, value] of Object.entries(attributes)) {
    const parsed = attributeParsers.get(key)?.(value);
    if (parsed !== undefined) {
      safe[key] = parsed;
    }
  }

  return safe;
}

const customerArgumentKey = new Map<ActionName, 'values' | 'changes'>([
  ['customers.create', 'values'],
  ['customers.update', 'changes'],
]);

export function customerArgumentAttributes(action: ActionName, args: unknown) {
  const key = customerArgumentKey.get(action);
  if (key === undefined || !isMetadataRecord(args) || !(key in args)) {
    return {};
  }

  const values = args[key];
  if (!isMetadataRecord(values)) {
    return {};
  }

  const attributes: Record<string, unknown> = {};
  for (const name of customerAttributeNames) {
    if (name in values) {
      attributes[name] = values[name];
    }
  }

  for (const key of ['balance', 'previousBalance'] as const) {
    const parsed = createCustomerInputSchema.shape[key].safeParse(attributes[key]);
    if (parsed.success) {
      const [whole, fraction = ''] = parsed.data.split('.');
      attributes[key] = `${whole}.${fraction.padEnd(2, '0')}`;
    }
  }

  return safeAttributes(attributes);
}

export function safeSignalAttributes(attributes: Record<string, unknown> = {}) {
  // Explicit placeholders block SDK scope values for omitted customer fields.
  // Span and final envelope filters reject these invalid domain values.
  return {
    customerNumber: 'null',
    stock: 'null',
    previousBalance: 'null',
    balance: 'null',
    donate: 'null',
    ...safeAttributes(attributes),
  };
}

export function scrubCodeLocation(value: string): string {
  const normalized = value.replaceAll('\\', '/');
  const redacted = normalized.replace(homeUsername, '$1[Filtered]');
  return codeUrl.test(redacted) ? redacted.replace(urlQueryFragment, '') : redacted;
}

export const signalNames = new Set([
  'application.action.count',
  'application.action.duration',
]);
export const logMessages = new Set([
  ...Object.keys(actions).map(action => `Application action ${action} completed`),
  'Application lifecycle completed',
]);

export interface TelemetryStacktrace {
  frames?: {filename?: string; abs_path?: string}[];
}

export interface TelemetryErrorEvent {
  sdk?: {settings?: {infer_ip?: 'auto' | 'never'}};
  environment?: string;
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  debug_meta?: {images?: object[]};
  modules?: Record<string, string>;
  threads?: {values?: {stacktrace?: TelemetryStacktrace}[]};
  exception?: {
    values?: {
      value?: string;
      mechanism?: object;
      stacktrace?: TelemetryStacktrace;
    }[];
  };
}

function scrubStacktrace(stacktrace: TelemetryStacktrace | undefined): void {
  for (const frame of stacktrace?.frames ?? []) {
    if (frame.filename !== undefined) {
      frame.filename = scrubCodeLocation(frame.filename);
    }

    if (frame.abs_path !== undefined) {
      frame.abs_path = scrubCodeLocation(frame.abs_path);
    }

    Reflect.deleteProperty(frame, 'vars');
  }
}

const privateErrorContexts = new Set(['customer', 'user', 'request']);

function isMetadataRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function scrubErrorContexts(contexts: TelemetryErrorEvent['contexts']): void {
  if (!contexts) {
    return;
  }

  for (const [name, context] of Object.entries(contexts)) {
    if (privateErrorContexts.has(name)) {
      delete contexts[name];
      continue;
    }

    if (!isMetadataRecord(context)) {
      continue;
    }

    scrubPrivateAttributes(context);
    if (name === 'trace' && 'data' in context && isMetadataRecord(context.data)) {
      scrubPrivateAttributes(context.data);
    }
  }
}

function scrubErrorSourceMetadata(event: TelemetryErrorEvent): void {
  for (const image of event.debug_meta?.images ?? []) {
    for (const key of ['code_file', 'debug_file']) {
      const value = Reflect.get(image, key);
      if (typeof value === 'string') {
        Reflect.set(image, key, scrubCodeLocation(value));
      }
    }
  }

  const modules = event.modules;
  if (!modules) {
    return;
  }

  for (const name of Object.keys(modules)) {
    const redacted = scrubCodeLocation(name);
    if (redacted !== name) {
      modules[redacted] = modules[name]!;
      delete modules[name];
    }
  }
}

export function sanitizeErrorEvent<T extends TelemetryErrorEvent>(
  event: T,
  process: 'main' | 'renderer',
  environment: TelemetryEnvironment,
  attributes: Record<string, unknown> = {}
): T {
  for (const key of ['user', 'request', 'message', 'logentry']) {
    Reflect.deleteProperty(event, key);
  }

  event.sdk = {...event.sdk, settings: {...event.sdk?.settings, infer_ip: 'never'}};
  event.environment = environment;
  for (const field of ['extra', 'tags'] as const) {
    const values: Record<string, unknown> = {
      ...event[field],
      ...safeSignalAttributes(attributes),
    };
    scrubPrivateAttributes(values);
    if ('process' in values || field === 'tags') {
      values.process = process;
    }

    if ('sentry.environment' in values) {
      values['sentry.environment'] = environment;
    }

    event[field] = values;
  }

  scrubErrorContexts(event.contexts);

  for (const exception of event.exception?.values ?? []) {
    exception.value = 'Unexpected application failure.';
    scrubStacktrace(exception.stacktrace);
  }

  for (const thread of event.threads?.values ?? []) {
    scrubStacktrace(thread.stacktrace);
  }

  scrubErrorSourceMetadata(event);
  return event;
}

const privateAttributes = new Set([
  'firstName',
  'lastName',
  'address',
  'city',
  'province',
  'postalCode',
  'phone',
  'email',
  'comments',
  'hasPickup',
  'session',
  'revision',
  'id',
  'customer',
  'arguments',
  'result',
  'query',
  'queryKey',
  'dsn',
  'path',
  'filename',
  'abs_path',
  'http.url',
  'http.target',
  'http.request.url',
  'browser.script.invoker',
  'db.query.text',
  'db.statement',
]);
const privateAttributePrefixes = [
  'user.',
  'params.',
  'db.query.parameter.',
  'ui.element.',
];

const codeLocationAttributes = new Set([
  'code.file.path',
  'code.filepath',
  'browser.script.source_url',
]);

function isPrivateAttribute(key: string, attributes: Record<string, unknown>): boolean {
  if (
    privateAttributes.has(key) ||
    privateAttributePrefixes.some(prefix => key.startsWith(prefix)) ||
    privateUrlAttribute.test(key) ||
    privateVitalAttribute.test(key)
  ) {
    return true;
  }

  const requiresValidation =
    key === 'sentry.trace.parent_span_id' ||
    key === 'sentry.message.template' ||
    key.startsWith('sentry.message.parameter.');
  return requiresValidation && attributeParsers.get(key)?.(attributes[key]) === undefined;
}

function scrubPrivateAttributes(attributes: Record<string, unknown>): void {
  for (const key of Object.keys(attributes)) {
    if (isPrivateAttribute(key, attributes)) {
      delete attributes[key];
    } else if (codeLocationAttributes.has(key)) {
      const value = attributes[key];
      if (typeof value === 'string') {
        attributes[key] = scrubCodeLocation(value);
      }
    }
  }

  for (const key of customerAttributeNames) {
    if (
      key in attributes &&
      !customerSchema.shape[key].safeParse(attributes[key]).success
    ) {
      delete attributes[key];
    }
  }
}

export function scrubBrowserSpan<
  T extends {name: string; attributes: Record<string, unknown>},
>(span: T): T {
  if (
    span.name === span.attributes['browser.web_vital.lcp.element'] ||
    span.name === span.attributes['browser.web_vital.inp.target']
  ) {
    span.name = '[Filtered]';
  } else {
    span.name = scrubCodeLocation(span.name);
  }

  scrubPrivateAttributes(span.attributes);

  return span;
}

export function shouldSampleTelemetry(percentage: number, random = Math.random): boolean {
  return percentage === 100 || (percentage > 0 && random() < percentage / 100);
}

const appMetricAttributes = new Set<string>([
  ...customerAttributeNames,
  'sentry.environment',
  'process',
]);

export function readEnvelopeAttributeValues(attributes: object): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, attribute] of Object.entries(attributes)) {
    if (isMetadataRecord(attribute) && 'value' in attribute) {
      values[key] = attribute.value;
    }
  }

  return values;
}

export function envelopeAttributeType(value: unknown): string {
  if (typeof value !== 'number') {
    return typeof value;
  }

  return Number.isInteger(value) ? 'integer' : 'double';
}

export function sanitizeLogMetricPayload(
  payload: unknown,
  environment: TelemetryEnvironment,
  process: 'main' | 'renderer'
): void {
  if (
    !isMetadataRecord(payload) ||
    !('items' in payload) ||
    !Array.isArray(payload.items)
  ) {
    return;
  }

  const items: unknown[] = payload.items;
  for (const item of items) {
    if (!isMetadataRecord(item) || !('attributes' in item)) {
      continue;
    }

    const original = item.attributes;
    const attributes: object = isMetadataRecord(original) ? original : {};
    const values = readEnvelopeAttributeValues(attributes);
    scrubPrivateAttributes(values);

    item.attributes = Object.fromEntries(
      Object.entries({...values, process, 'sentry.environment': environment}).map(
        ([key, value]) => [
          key,
          appMetricAttributes.has(key)
            ? {type: envelopeAttributeType(value), value}
            : {...Reflect.get(attributes, key), value},
        ]
      )
    );
  }
}
