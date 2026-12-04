import * as Sentry from '@sentry/electron/main';
import type {TelemetryEnvironment} from '@shop-things/contract';
import {safeAttributes, safeOperation} from '@shop-things/contract/monitoring';
import {safeQueryAttributes} from '@shop-things/db';
import type {QueryObserver, QueryCompletion, SafeQueryDetails} from '@shop-things/db';

const traceIdPattern = /^[a-f0-9]{32}$/;
const spanIdPattern = /^[a-f0-9]{16}$/;
const emptyTraceId = '0'.repeat(32);
const emptySpanId = '0'.repeat(16);

export type SpanJSON = ReturnType<typeof Sentry.spanToJSON>;
type SpanMetadata = Pick<SpanJSON, 'name' | 'status' | 'attributes'>;
interface OwnedQuery {
  details: SafeQueryDetails;
  action: Record<string, string | number | boolean>;
  completion?: QueryCompletion;
}

function projectQuery(query: OwnedQuery): SpanMetadata {
  const attributes = {
    ...safeAttributes(query.action),
    ...safeQueryAttributes(query.details),
    'sentry.op': 'db.query',
  };
  const {completion} = query;
  if (completion) {
    Object.assign(
      attributes,
      safeAttributes({outcome: completion.outcome, duration_ms: completion.durationMs})
    );
  }

  return {
    name: 'database.query',
    status: completion?.outcome === 'error' ? 'error' : 'ok',
    attributes,
  };
}

function safeSpanIdentifiers(span: SpanJSON) {
  return {
    trace_id: traceIdPattern.test(span.trace_id) ? span.trace_id : emptyTraceId,
    span_id: spanIdPattern.test(span.span_id) ? span.span_id : emptySpanId,
    ...(spanIdPattern.test(span.parent_span_id ?? '')
      ? {parent_span_id: span.parent_span_id}
      : {}),
  };
}

function safeSpanTimestamps(span: SpanJSON) {
  return {
    start_timestamp: Number.isFinite(span.start_timestamp) ? span.start_timestamp : 0,
    ...(Number.isFinite(span.end_timestamp) ? {end_timestamp: span.end_timestamp} : {}),
  };
}

function readEnvelopeAttributes(raw: SpanJSON): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  for (const [name, attribute] of Object.entries(raw.attributes ?? {})) {
    if (typeof attribute === 'object' && attribute !== null && 'value' in attribute) {
      attributes[name] = attribute.value;
    }
  }

  return attributes;
}

function envelopeAttributeType(value: unknown): string {
  if (typeof value !== 'number') {
    return typeof value;
  }

  return Number.isInteger(value) ? 'integer' : 'double';
}

export function createQuerySpans(
  environment: TelemetryEnvironment,
  currentAction: () => Record<string, string | number | boolean> | undefined
) {
  const owned = new Map<string, OwnedQuery>();
  function key(traceId: string, spanId: string) {
    return `${traceId}:${spanId}`;
  }

  function observer(details: Readonly<SafeQueryDetails>): ReturnType<QueryObserver> {
    let span: Sentry.Span;
    let query: OwnedQuery;
    let spanKey: string | undefined;
    try {
      query = {details: {...details}, action: safeAttributes(currentAction())};
      span = Sentry.startInactiveSpan({
        name: 'database.query',
        op: 'db.query',
        attributes: query.action,
      });
      if (span.isRecording()) {
        const context = span.spanContext();
        spanKey = key(context.traceId, context.spanId);
        owned.set(spanKey, query);
      }
    } catch {
      return;
    }

    let finished = false;
    return completion => {
      if (finished) {
        return;
      }

      finished = true;
      query.completion = {...completion};
      try {
        span.setStatus({code: completion.outcome === 'error' ? 2 : 1});
      } catch {}

      try {
        span.end();
      } catch {
        if (spanKey) {
          owned.delete(spanKey);
        }
      }
    };
  }

  function project(span: SpanJSON): SpanJSON {
    try {
      const query = owned.get(key(span.trace_id, span.span_id));
      const metadata: SpanMetadata = query
        ? projectQuery(query)
        : {
            name: safeOperation(span.name === 'database.query' ? undefined : span.name),
            status: span.status === 'error' ? 'error' : 'ok',
            attributes: safeAttributes(span.attributes),
          };

      return {
        ...safeSpanIdentifiers(span),
        name: metadata.name,
        ...safeSpanTimestamps(span),
        status: metadata.status,
        is_segment: span.is_segment === true,
        attributes: {
          ...metadata.attributes,
          process: 'main',
          'sentry.environment': environment,
        },
      };
    } catch {
      return {
        trace_id: emptyTraceId,
        span_id: emptySpanId,
        name: 'application.operation',
        start_timestamp: 0,
        status: 'error',
        is_segment: false,
        attributes: {process: 'main', 'sentry.environment': environment},
      };
    }
  }

  function sanitizeEnvelope(payload: unknown): void {
    if (typeof payload !== 'object' || payload === null || !('items' in payload)) {
      return;
    }

    const items: unknown[] = Array.isArray(payload.items) ? payload.items : [];
    payload.items = items.flatMap(item => {
      try {
        if (typeof item !== 'object' || item === null) {
          return [];
        }

        const raw = item as SpanJSON;
        const projected = project({...raw, attributes: readEnvelopeAttributes(raw)});
        owned.delete(key(raw.trace_id, raw.span_id));
        return [
          {
            ...projected,
            end_timestamp: projected.end_timestamp ?? projected.start_timestamp,
            attributes: Object.fromEntries(
              Object.entries(projected.attributes).map(([name, value]) => [
                name,
                {type: envelopeAttributeType(value), value},
              ])
            ),
          },
        ];
      } catch {
        return [];
      }
    });
  }

  return {observer, project, sanitizeEnvelope};
}
