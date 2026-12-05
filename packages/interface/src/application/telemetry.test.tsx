import * as Sentry from '@sentry/react';
import {defaultTelemetrySampling} from '@shop-things/contract/schemas';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {expect, test, vi} from 'vitest';

import {initializeRendererTelemetry} from './telemetry';

const sdk = vi.hoisted(() => ({
  captureException: vi.fn(),
  setStatus: vi.fn(),
  end: vi.fn(),
}));

vi.mock('@sentry/react', async importOriginal => {
  const sentry = await importOriginal<typeof Sentry>();
  return {
    ...sentry,
    init: vi.fn(),
    getClient: () => undefined,
    captureException: sdk.captureException,
    startInactiveSpan: vi.fn(() => ({setStatus: sdk.setStatus, end: sdk.end})),
    withActiveSpan: (_span: unknown, callback: () => void) => callback(),
    logger: {fmt: String.raw, info: vi.fn()},
    metrics: {count: vi.fn(), distribution: vi.fn()},
    reactErrorHandler: vi.fn(),
  };
});

test('React render errors remain visible locally when monitoring is disabled', () => {
  const {reportReactError} = initializeRendererTelemetry(
    null,
    defaultTelemetrySampling,
    'development'
  );
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('Render failed');
  function BrokenView(): never {
    throw error;
  }

  const element = document.createElement('div');
  const root = createRoot(element, {
    onCaughtError: reportReactError,
    onUncaughtError: reportReactError,
    onRecoverableError: reportReactError,
  });
  try {
    flushSync(() => root.render(<BrokenView />));
    expect(logged).toHaveBeenCalledWith(error);
  } finally {
    flushSync(() => root.unmount());
    logged.mockRestore();
  }
});

test('active monitoring ignores missing exceptions and forwards transport faults with safe attributes', () => {
  const {captureException, observe} = initializeRendererTelemetry(
    'https://example.invalid/1',
    defaultTelemetrySampling,
    'development'
  );
  captureException(null);
  captureException(undefined);

  const observation = {
    action: 'customers.list',
    durationMs: 12,
    attributes: {email: 'private@example.invalid'},
  } as const;
  const error = new Error('Transport failed');
  observe({
    ...observation,
    outcome: 'error',
    fault: {kind: 'transport', error},
  });
  observe({...observation, outcome: 'error', fault: {kind: 'invalid-result'}});
  observe({...observation, outcome: 'success'});

  const attributes = {action: 'customers.list', outcome: 'error', process: 'renderer'};
  expect(sdk.captureException.mock.calls).toEqual([
    [error, {data: {actionAttributes: attributes}}],
    [
      expect.objectContaining({message: 'Malformed application response.'}),
      {data: {actionAttributes: attributes}},
    ],
  ]);
  expect(sdk.setStatus.mock.calls).toEqual([[{code: 2}], [{code: 2}], [{code: 1}]]);
  expect(sdk.end).toHaveBeenCalledTimes(3);
});
