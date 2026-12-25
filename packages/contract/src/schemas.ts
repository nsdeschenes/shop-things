import {z} from 'zod';

const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const nonnegativeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const token = z.string().min(1);
const moneyInput = z.string().regex(/^-?\d+(?:\.\d{1,2})?$/);
const moneyOutput = z.string().regex(/^-?\d+\.\d{2}$/);
const editableFields = {
  firstName: z.string(),
  lastName: z.string(),
  address: z.string(),
  city: z.string(),
  province: z.string(),
  postalCode: z.string(),
  phone: z.string(),
  email: z.string(),
  stock: nonnegativeInteger,
  balance: moneyInput,
  previousBalance: moneyInput,
  donate: z.boolean(),
  hasPickup: z.boolean(),
  comments: z.string(),
};

export const createCustomerInputSchema = z.strictObject(editableFields);

export const updateCustomerInputSchema = z
  .strictObject({...editableFields, customerNumber: positiveInteger})
  .partial()
  .refine(
    value =>
      !Object.hasOwn(value, 'customerNumber') || value.customerNumber !== undefined,
    {path: ['customerNumber'], message: 'Customer number is required.'}
  );

export const customerSchema = z.strictObject({
  ...editableFields,
  id: positiveInteger,
  customerNumber: positiveInteger,
  balance: moneyOutput,
  previousBalance: moneyOutput,
});

export const customerNumberQuerySchema = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(positiveInteger);

export const customerTargetSchema = z.strictObject({session: token, id: positiveInteger});

export const customerReferenceSchema = customerTargetSchema.extend({revision: token});

export const customerRecordSchema = z
  .strictObject({customer: customerSchema, reference: customerReferenceSchema})
  .refine(
    record => record.customer.id === record.reference.id,
    'Customer/reference IDs must match'
  );

export const errorCodeSchema = z.enum([
  'VALIDATION',
  'STALE_REVISION',
  'STALE_SESSION',
  'CUSTOMER_DELETED',
  'DATABASE_UNAVAILABLE',
  'BUSY',
  'INTERNAL',
  'UNAUTHORIZED',
]);

export const errorSchema = z.strictObject({
  code: errorCodeSchema,
  message: z.string(),
  fieldErrors: z.record(z.string(), z.string()).optional(),
});

export const databaseStateSchema = z
  .strictObject({
    available: z.boolean(),
    selectedPath: token.nullable(),
    session: token.nullable(),
    version: nonnegativeInteger,
    recoveryError: errorSchema.optional(),
  })
  .refine(
    state =>
      state.available
        ? state.session !== null && state.selectedPath !== null
        : state.session === null,
    'Available state requires a path and session; unavailable state cannot have a session'
  );

export const draftRequestSchema = z.strictObject({requestId: token, documentId: token});

export const draftReplySchema = draftRequestSchema.extend({hasUnsavedDraft: z.boolean()});

export const draftResolutionSchema = draftRequestSchema.extend({
  outcome: z.enum(['committed', 'aborted']),
});

function resultSchema<T extends z.ZodType>(value: T) {
  return z.discriminatedUnion('status', [
    z.strictObject({status: z.literal('success'), value}),
    z.strictObject({status: z.literal('cancelled')}),
    z.strictObject({status: z.literal('error'), error: errorSchema}),
  ]);
}

function action<A extends z.ZodType, R extends z.ZodType>(args: A, value: R) {
  return {arguments: args, result: resultSchema(value)};
}

const sessionArguments = z.strictObject({session: token});

export const importRowSchema = z.strictObject({
  recordNumber: positiveInteger,
  sourceCustomerNumber: positiveInteger.nullable(),
  assignedCustomerNumber: positiveInteger.nullable(),
  proposedCustomerNumber: positiveInteger.optional(),
  editedFields: z.array(z.enum(['email', 'phone'])).optional(),
  collisionFields: z.array(z.enum(['email', 'phone'])).optional(),
  values: createCustomerInputSchema,
  matches: z.array(token),
  choice: z.enum(['include', 'unresolved', 'add', 'skip']),
});
export const importMatchGroupSchema = z.strictObject({
  id: token,
  reason: z.enum(['name', 'email', 'phone']),
  targets: z.array(
    z.discriminatedUnion('kind', [
      z.strictObject({kind: z.literal('csv'), recordNumber: positiveInteger}),
      z.strictObject({
        kind: z.literal('customer'),
        id: positiveInteger,
        customerNumber: positiveInteger,
        firstName: z.string(),
        lastName: z.string(),
      }),
    ])
  ),
});
export const importReviewSchema = z.strictObject({
  importId: token,
  session: token,
  fileName: z.string(),
  status: z.enum(['ready', 'rejected', 'empty']),
  rows: z.array(importRowSchema),
  matchGroups: z.array(importMatchGroupSchema),
  diagnostics: z.array(
    z.strictObject({
      recordNumber: positiveInteger.nullable(),
      column: z.string(),
      reason: z.string(),
    })
  ),
  sourceRecordCount: nonnegativeInteger,
  includedCount: nonnegativeInteger,
  skippedCount: nonnegativeInteger,
  unresolvedCount: nonnegativeInteger,
  choicesResolved: z.boolean(),
  invalidRecordCount: nonnegativeInteger,
  omittedDiagnosticCount: nonnegativeInteger,
  numberChangeCount: nonnegativeInteger,
});

const dsnSyntax =
  /^https?:\/\/[a-zA-Z0-9_]+@(?:[a-zA-Z0-9_.-]+|\[[a-zA-Z0-9:.%]+\])(?::[0-9]+)?\/(?:[a-zA-Z0-9_-]+\/)*[0-9]+$/;

const telemetryDsnSchema = z
  .string()
  .max(2048)
  .refine(
    value => dsnSyntax.test(value) && URL.canParse(value),
    'Enter a valid HTTP or HTTPS Sentry DSN.'
  );

const samplingPercentage = z.number().min(0).max(100);
const samplingSignals = ['errors', 'traces', 'logs', 'metrics'] as const;
export const defaultTelemetrySampling = Object.freeze({
  errors: 100,
  traces: 100,
  logs: 100,
  metrics: 100,
});
export const telemetrySamplingSchema = z.strictObject({
  errors: samplingPercentage,
  traces: samplingPercentage,
  logs: samplingPercentage.default(defaultTelemetrySampling.logs),
  metrics: samplingPercentage.default(defaultTelemetrySampling.metrics),
});
export const telemetryConfigurationSchema = z.strictObject({
  dsn: telemetryDsnSchema.nullable(),
  sampling: telemetrySamplingSchema,
});

export const telemetryEnvironmentSchema = z.enum(['development', 'production']);

export function telemetryDsnSchemaForEnvironment(
  environment: z.infer<typeof telemetryEnvironmentSchema>
) {
  return telemetryDsnSchema.pipe(
    z.string().refine(dsn => {
      const url = new URL(dsn);
      return (
        environment === 'development' ||
        url.protocol === 'https:' ||
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      );
    }, 'Use an HTTPS Sentry DSN in production. HTTP is allowed only for localhost, 127.0.0.1, or [::1].')
  );
}

export const telemetrySettingsStateSchema = z
  .strictObject({
    environment: telemetryEnvironmentSchema,
    savedDsn: telemetryDsnSchema.nullable(),
    activeDsn: telemetryDsnSchema.nullable(),
    savedSampling: telemetrySamplingSchema,
    activeSampling: telemetrySamplingSchema,
    activeEnabled: z.boolean(),
    restartRequired: z.boolean(),
  })
  .refine(state => {
    const dsn = telemetryDsnSchemaForEnvironment(state.environment).nullable();
    return (
      dsn.safeParse(state.savedDsn).success && dsn.safeParse(state.activeDsn).success
    );
  }, 'Monitoring destination is not allowed in this environment.')
  .refine(state => {
    const changed =
      state.savedDsn !== state.activeDsn ||
      samplingSignals.some(
        signal => state.savedSampling[signal] !== state.activeSampling[signal]
      );
    return (
      state.activeEnabled === (state.activeDsn !== null) &&
      state.restartRequired === changed
    );
  }, 'Monitoring state does not match its configuration.');

const squareConnectionSchema = z.strictObject({configured: z.boolean()});
const squareTimestamp = z.iso.datetime({offset: true});
export const squareAppointmentsRangeSchema = z
  .strictObject({startAt: squareTimestamp, endAt: squareTimestamp})
  .refine(({startAt, endAt}) => {
    const duration = Date.parse(endAt) - Date.parse(startAt);
    return duration > 0 && duration <= 31 * 24 * 60 * 60 * 1000;
  }, 'Choose a date range of up to 31 days.');
export const squareAppointmentSchema = z.strictObject({
  id: token,
  startAt: squareTimestamp,
  durationMinutes: nonnegativeInteger.nullable(),
  transitionMinutes: nonnegativeInteger.optional(),
  name: z.string(),
  service: z.string(),
  customerEmail: z.string().optional(),
});

export const actions = {
  'square.status': action(z.undefined(), squareConnectionSchema),
  'square.save': action(
    z.strictObject({
      accessToken: z.string().trim().min(1).max(1024).regex(/^\S+$/).nullable(),
    }),
    squareConnectionSchema
  ),
  'square.listAppointments': action(
    squareAppointmentsRangeSchema,
    z.array(squareAppointmentSchema)
  ),
  'telemetry.status': action(z.undefined(), telemetrySettingsStateSchema),
  'telemetry.save': action(telemetryConfigurationSchema, telemetrySettingsStateSchema),
  'imports.commit': action(
    sessionArguments.extend({importId: token}),
    z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('committed'),
        session: token,
        addedCount: nonnegativeInteger,
        skippedCount: nonnegativeInteger,
      }),
      z.strictObject({kind: z.literal('changed'), review: importReviewSchema}),
    ])
  ),
  'imports.prepare': action(sessionArguments, z.strictObject({importId: token})),
  'imports.review': action(
    sessionArguments.extend({importId: token}),
    importReviewSchema
  ),
  'imports.resolve': action(
    z.union([
      sessionArguments.extend({
        importId: token,
        recordNumber: positiveInteger,
        choice: z.enum(['add', 'skip']),
      }),
      sessionArguments.extend({
        importId: token,
        recordNumber: positiveInteger,
        field: z.enum(['email', 'phone']),
        value: z.string(),
      }),
    ]),
    importReviewSchema
  ),
  'customers.list': action(
    sessionArguments
      .extend({query: z.string(), exactNumber: z.boolean().optional()})
      .refine(
        ({query, exactNumber}) =>
          !exactNumber || customerNumberQuerySchema.safeParse(query).success
      ),
    z.array(customerRecordSchema)
  ),
  'customers.nextNumber': action(sessionArguments, positiveInteger),
  'customers.get': action(customerTargetSchema, customerRecordSchema),
  'customers.create': action(
    sessionArguments.extend({values: createCustomerInputSchema}),
    customerRecordSchema
  ),
  'customers.update': action(
    z.strictObject({
      reference: customerReferenceSchema,
      changes: updateCustomerInputSchema,
    }),
    customerRecordSchema
  ),
  'customers.delete': action(
    z.strictObject({reference: customerReferenceSchema}),
    z.strictObject({deleted: z.literal(true)})
  ),
  'database.status': action(z.undefined(), databaseStateSchema),
  'database.retry': action(z.undefined(), databaseStateSchema),
  'database.create': action(z.undefined(), databaseStateSchema),
  'database.open': action(z.undefined(), databaseStateSchema),
  'database.backup': action(sessionArguments, z.strictObject({path: token})),
  'database.restore': action(z.undefined(), databaseStateSchema),
  'exports.csv': action(sessionArguments, z.strictObject({path: token})),
  'drafts.confirmDiscard': action(
    z.undefined(),
    z.strictObject({approved: z.literal(true)})
  ),
};
