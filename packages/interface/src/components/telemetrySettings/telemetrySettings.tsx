import type {TelemetrySampling, TelemetrySettingsState} from '@shop-things/contract';
import {
  defaultTelemetrySampling,
  telemetryDsnSchemaForEnvironment,
  telemetrySamplingSchema,
} from '@shop-things/contract/schemas';
import * as stylex from '@stylexjs/stylex';
import {useEffect, useState, useSyncExternalStore} from 'react';

import type {Application} from '../../application/controller';
import {colors} from '../../styles/colors.stylex';
import Button from '../button/button';
import Input from '../input/input';

const styles = stylex.create({
  section: {
    padding: 24,
    borderColor: colors.border,
    borderRadius: 10,
    borderStyle: 'solid',
    borderWidth: 1,
    backgroundColor: colors.surface,
    marginBottom: 28,
  },
  title: {fontSize: 20, fontWeight: 600, marginBottom: 8},
  description: {color: colors.textMuted, fontSize: 14, lineHeight: 1.6, marginBottom: 16},
  hint: {color: colors.textMuted, fontSize: 14, lineHeight: 1.6},
  field: {
    gap: 8,
    display: 'flex',
    flexDirection: 'column',
    marginBottom: 16,
    maxWidth: 640,
  },
  label: {fontSize: 14, fontWeight: 500},
  error: {color: colors.errorText, marginTop: 12},
  status: {fontSize: 14, marginTop: 12},
});

const samplingFields = [
  {
    key: 'errors',
    label: 'Error sampling (%)',
    description: 'Percentage of errors to send.',
  },
  {
    key: 'traces',
    label: 'Trace sampling (%)',
    description: 'Percentage of performance traces to send.',
  },
  {
    key: 'logs',
    label: 'Log sampling (%)',
    description: 'Percentage of log entries to send.',
  },
  {
    key: 'metrics',
    label: 'Metric sampling (%)',
    description: 'Percentage of metric measurements to send. Counts are not scaled up.',
  },
] as const;

function SamplingInput({
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  field: (typeof samplingFields)[number];
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = `sentry-sampling-${field.key}`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  return (
    <div {...stylex.props(styles.field)}>
      <label htmlFor={id} {...stylex.props(styles.label)}>
        {field.label}
      </label>
      <Input
        id={id}
        type="number"
        min={0}
        max={100}
        step="any"
        value={value}
        disabled={disabled}
        aria-describedby={error ? `${helpId} ${errorId}` : helpId}
        aria-invalid={error ? true : undefined}
        onChange={event => onChange(event.target.value)}
      />
      <p id={helpId} {...stylex.props(styles.hint)}>
        {field.description}
      </p>
      {error && (
        <p id={errorId} role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </div>
  );
}

function monitoringDraft(settings: TelemetrySettingsState | null) {
  const sampling = settings?.savedSampling ?? defaultTelemetrySampling;
  return {
    dsn: settings?.savedDsn ?? '',
    sampling: {
      errors: String(sampling.errors),
      traces: String(sampling.traces),
      logs: String(sampling.logs),
      metrics: String(sampling.metrics),
    },
  };
}

function parseSampling(sampling: ReturnType<typeof monitoringDraft>['sampling']) {
  const percentages = {
    errors: Number(sampling.errors),
    traces: Number(sampling.traces),
    logs: Number(sampling.logs),
    metrics: Number(sampling.metrics),
  };
  const fieldErrors: Partial<Record<keyof TelemetrySampling, string>> = {};
  for (const field of samplingFields) {
    if (
      !sampling[field.key].trim() ||
      !telemetrySamplingSchema.shape[field.key].safeParse(percentages[field.key]).success
    ) {
      fieldErrors[field.key] = 'Enter a percentage from 0 to 100.';
    }
  }

  return {percentages, fieldErrors};
}

function useMonitoringSettings(application: Application) {
  const applicationState = useSyncExternalStore(
    application.subscribe,
    application.getState
  );
  const [settings, setSettings] = useState<TelemetrySettingsState | null>(null);
  const [{dsn, sampling}, setDraft] = useState(() => monitoringDraft(null));
  const [samplingErrors, setSamplingErrors] = useState<
    Partial<Record<keyof TelemetrySampling, string>>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const live = applicationState.mode === 'live';
  const controlsDisabled = !live || !settings || saving;
  const destination = dsn.trim() || null;
  const unchanged =
    settings !== null &&
    destination === settings.savedDsn &&
    samplingFields.every(
      field => sampling[field.key] === String(settings.savedSampling[field.key])
    );
  const loadError =
    error ??
    (!application.getClient()
      ? 'Could not load monitoring settings. Reopen Settings to try again.'
      : null);
  useEffect(() => {
    let active = true;
    const client = application.getClient();
    if (!client) {
      return;
    }

    void client.telemetry.status().then(result => {
      if (!active) {
        return;
      }

      if (result.status === 'success') {
        setSettings(result.value);
        setDraft(monitoringDraft(result.value));
      } else {
        setError('Could not load monitoring settings. Reopen Settings to try again.');
      }
    });
    return () => {
      active = false;
    };
  }, [application]);

  function changeSampling(field: keyof TelemetrySampling, value: string) {
    setDraft(previous => ({
      ...previous,
      sampling: {...previous.sampling, [field]: value},
    }));
    setSamplingErrors({...samplingErrors, [field]: undefined});
    setSaved(false);
    setError(null);
  }

  async function save() {
    if (!settings) {
      return;
    }

    setValidationError(null);
    setSamplingErrors({});
    const parsedDsn = telemetryDsnSchemaForEnvironment(settings.environment)
      .nullable()
      .safeParse(destination);
    if (!parsedDsn.success) {
      setValidationError(
        `${parsedDsn.error.issues[0]?.message} Leave it blank to disable monitoring.`
      );
      return;
    }

    const {percentages, fieldErrors} = parseSampling(sampling);
    if (Object.keys(fieldErrors).length > 0) {
      setSamplingErrors(fieldErrors);
      return;
    }

    const client = application.getClient();
    if (!client) {
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const result = await client.telemetry.save({
        dsn: destination,
        sampling: percentages,
      });
      if (result.status === 'success') {
        setSettings(result.value);
        setDraft(monitoringDraft(result.value));
        setSaved(true);
      } else if (result.status === 'error') {
        setError('Could not save monitoring settings. Try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  function changeDestination(value: string) {
    setDraft(previous => ({...previous, dsn: value}));
    setSaved(false);
    setError(null);
    setValidationError(null);
  }

  return {
    settings,
    dsn,
    sampling,
    samplingErrors,
    validationError,
    saving,
    saved,
    live,
    controlsDisabled,
    unchanged,
    loadError,
    changeSampling,
    changeDestination,
    save,
  };
}

export default function TelemetrySettings({application}: {application: Application}) {
  const {
    settings,
    dsn,
    sampling,
    samplingErrors,
    validationError,
    saving,
    saved,
    live,
    controlsDisabled,
    unchanged,
    loadError,
    changeSampling,
    changeDestination,
    save,
  } = useMonitoringSettings(application);

  return (
    <section aria-label="Monitoring" {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>Monitoring</h2>
      <p {...stylex.props(styles.description)}>
        Send application errors, performance traces, logs, and metrics to your Sentry
        project. Customer number, stock, balances, and donation flag supplied when
        creating or updating a customer may be reported. Personal fields and selected data
        file locations are excluded. Application code locations may be reported. Leave the
        DSN blank to disable monitoring after restarting.
      </p>
      <p {...stylex.props(styles.description)}>
        Production requires HTTPS for remote destinations. HTTP is allowed only for
        localhost, 127.0.0.1, or [::1]. Development also allows remote HTTP.
      </p>
      {!live && (
        <p {...stylex.props(styles.description)}>
          Monitoring settings are available in the desktop app. Preview sends no
          monitoring data.
        </p>
      )}
      <form
        noValidate
        onSubmit={event => {
          event.preventDefault();
          void save();
        }}
      >
        <div {...stylex.props(styles.field)}>
          <label htmlFor="sentry-dsn" {...stylex.props(styles.label)}>
            Sentry DSN
          </label>
          <Input
            id="sentry-dsn"
            type="text"
            value={dsn}
            autoComplete="off"
            spellCheck={false}
            disabled={controlsDisabled}
            aria-describedby={
              validationError ? 'monitoring-state sentry-dsn-error' : 'monitoring-state'
            }
            aria-invalid={validationError ? true : undefined}
            onChange={event => changeDestination(event.target.value)}
          />
          {validationError && (
            <p id="sentry-dsn-error" role="alert" {...stylex.props(styles.error)}>
              {validationError}
            </p>
          )}
        </div>
        <p {...stylex.props(styles.description)}>
          Sampling applies across the app after restarting. Use 0% to send none or 100% to
          send all.
        </p>
        {samplingFields.map(field => (
          <SamplingInput
            key={field.key}
            field={field}
            value={sampling[field.key]}
            error={samplingErrors[field.key]}
            disabled={controlsDisabled}
            onChange={value => changeSampling(field.key, value)}
          />
        ))}
        <Button variant="primary" type="submit" disabled={controlsDisabled || unchanged}>
          {saving ? 'Saving monitoring' : 'Save monitoring'}
        </Button>
      </form>
      <MonitoringStatus settings={settings} saved={saved} />
      {loadError && (
        <p role="alert" {...stylex.props(styles.error)}>
          {loadError}
        </p>
      )}
    </section>
  );
}

function MonitoringStatus({
  settings,
  saved,
}: {
  settings: TelemetrySettingsState | null;
  saved: boolean;
}) {
  const status = settings === null ? 'unknown' : settings.activeEnabled ? 'on' : 'off';
  return (
    <p id="monitoring-state" role="status" {...stylex.props(styles.status)}>
      {status === 'unknown'
        ? 'Monitoring status is unknown for this session.'
        : `Monitoring is ${status} for this session.`}
      {settings?.restartRequired
        ? ' Restart Shop Things to apply the saved change.'
        : saved
          ? ' Monitoring settings saved.'
          : ''}
    </p>
  );
}
