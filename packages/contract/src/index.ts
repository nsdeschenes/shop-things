import type {z} from 'zod';

import type {
  actions,
  squareAppointmentSchema,
  squareAppointmentsRangeSchema,
  telemetrySettingsStateSchema,
  telemetryEnvironmentSchema,
  telemetrySamplingSchema,
  telemetryConfigurationSchema,
  importReviewSchema,
  importRowSchema,
  customerSchema,
  customerRecordSchema,
  createCustomerInputSchema,
  updateCustomerInputSchema,
  customerTargetSchema,
  customerReferenceSchema,
  databaseStateSchema,
  errorCodeSchema,
  errorSchema,
  draftRequestSchema,
  draftReplySchema,
  draftResolutionSchema,
} from './schemas.js';
export type ImportReview = z.infer<typeof importReviewSchema>;
export type ImportRow = z.infer<typeof importRowSchema>;
export type Customer = z.infer<typeof customerSchema>;
export type CustomerRecord = z.infer<typeof customerRecordSchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerInputSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerInputSchema>;
export type CustomerTarget = z.infer<typeof customerTargetSchema>;
export type CustomerReference = z.infer<typeof customerReferenceSchema>;
export type DatabaseState = z.infer<typeof databaseStateSchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type ContractError = z.infer<typeof errorSchema>;
export type DraftRequest = z.infer<typeof draftRequestSchema>;
export type DraftReply = z.infer<typeof draftReplySchema>;
export type DraftResolution = z.infer<typeof draftResolutionSchema>;
export type TelemetryEnvironment = z.infer<typeof telemetryEnvironmentSchema>;
export type TelemetrySettingsState = z.infer<typeof telemetrySettingsStateSchema>;
export type TelemetrySampling = z.infer<typeof telemetrySamplingSchema>;
export type TelemetryConfiguration = z.infer<typeof telemetryConfigurationSchema>;
export type SquareAppointment = z.infer<typeof squareAppointmentSchema>;
export type SquareAppointmentsRange = z.infer<typeof squareAppointmentsRangeSchema>;
export type ActionName = keyof typeof actions;
export type ActionArguments = {
  [K in ActionName]: z.infer<(typeof actions)[K]['arguments']>;
};
export type ActionResults = {[K in ActionName]: z.infer<(typeof actions)[K]['result']>};
export type ActionMethod<K extends ActionName> = undefined extends ActionArguments[K]
  ? () => Promise<ActionResults[K]>
  : (args: ActionArguments[K]) => Promise<ActionResults[K]>;
export type ActionHandlers = {[K in ActionName]: ActionMethod<K>};

export type BridgeActionGroup<G extends string> = {
  [K in ActionName as K extends `${G}.${infer M}` ? M : never]: ActionMethod<K>;
};

export type DraftProtection = {
  prepare: (request: DraftRequest) => Promise<DraftReply>;
  resolve: (resolution: DraftResolution) => void;
};

export type ShopThingsBridge = {
  telemetry: BridgeActionGroup<'telemetry'>;
  square: BridgeActionGroup<'square'>;
  customers: BridgeActionGroup<'customers'>;
  database: BridgeActionGroup<'database'> & {
    onStateChanged: (callback: (state: DatabaseState) => void) => () => void;
  };
  imports: BridgeActionGroup<'imports'>;
  exports: BridgeActionGroup<'exports'>;
  drafts: BridgeActionGroup<'drafts'> & {
    registerProtection: (protection: DraftProtection) => () => void;
  };
};

export type Client = ShopThingsBridge;
