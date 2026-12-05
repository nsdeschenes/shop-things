import * as stylex from '@stylexjs/stylex';
import {useQuery} from '@tanstack/react-query';
import {useState, useSyncExternalStore} from 'react';

import type {Application} from '../../application/controller';
import {squareAppointmentsKey, squareStatusOptions} from '../../application/square';
import {colors} from '../../styles/colors.stylex';
import settingsPanelStyles from '../../styles/settingsPanelStyles';
import Button from '../button/button';
import Input from '../input/input';

const styles = stylex.create({
  form: {gap: 16, display: 'grid', marginTop: 28, maxWidth: 640},
  field: {gap: 14, display: 'grid'},
  label: {fontSize: 14, fontWeight: 600},
  actions: {gap: 8, display: 'flex', flexWrap: 'wrap'},
  feedback: {fontSize: 14, lineHeight: 1.6, marginTop: 12},
  error: {color: colors.errorText},
});

export default function SquareSettings({application}: {application: Application}) {
  const state = useSyncExternalStore(application.subscribe, application.getState);
  const live = state.mode === 'live' && application.getClient() !== null;
  const statusOptions = squareStatusOptions(application);
  const connection = useQuery({...statusOptions, enabled: live});
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const accessToken = token.trim();
  const {connected, canDisconnect, feedbackError, hasError} = squareConnectionStatus(
    connection,
    error
  );

  async function save(accessToken: string | null) {
    setSaving(true);
    setError(undefined);
    try {
      const result = await application.getClient()?.square.save({accessToken});
      if (result?.status === 'success') {
        setToken('');
        await application.queryClient.cancelQueries({queryKey: statusOptions.queryKey});
        application.queryClient.setQueryData(statusOptions.queryKey, result.value);
        await application.queryClient.resetQueries({queryKey: squareAppointmentsKey});
      } else {
        setError(
          result?.status === 'error'
            ? result.error.message
            : 'Could not save the Square connection.'
        );
      }
    } catch {
      setError('Could not save the Square connection.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section {...stylex.props(settingsPanelStyles.panel)}>
      <h2 {...stylex.props(settingsPanelStyles.title)}>Square Appointments</h2>
      <p {...stylex.props(settingsPanelStyles.description)}>
        Use a production access token from your Square Developer Console to view booked
        appointments.
      </p>
      {live ? (
        <>
          <form
            {...stylex.props(styles.form)}
            onSubmit={event => {
              event.preventDefault();
              if (canSubmitSquare(saving, accessToken)) {
                void save(accessToken);
              }
            }}
          >
            <div {...stylex.props(styles.field)}>
              <label htmlFor="square-access-token" {...stylex.props(styles.label)}>
                Production access token
              </label>
              <Input
                id="square-access-token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={1024}
                disabled={saving}
                value={token}
                onChange={event => setToken(event.target.value)}
              />
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button
                type="submit"
                variant="primary"
                disabled={!accessToken}
                busy={saving}
              >
                {connected ? 'Replace token' : 'Connect Square'}
              </Button>
              {canDisconnect && (
                <Button type="button" disabled={saving} onClick={() => void save(null)}>
                  Disconnect
                </Button>
              )}
            </div>
          </form>
          <SquareConnectionFeedback
            checking={connection.isPending}
            configured={connection.data?.configured}
            error={feedbackError}
            hasError={hasError}
          />
        </>
      ) : (
        <p {...stylex.props(settingsPanelStyles.hint)}>
          Open the desktop app to connect Square.
        </p>
      )}
    </section>
  );
}

function squareConnectionStatus(
  connection: {
    data: {configured: boolean} | undefined;
    isError: boolean;
    error: Error | null;
  },
  saveError: string | undefined
) {
  const connected = connection.data?.configured === true;
  return {
    connected,
    canDisconnect: connected || connection.isError,
    feedbackError: saveError ?? connection.error?.message,
    hasError: Boolean(saveError || connection.error),
  };
}

function canSubmitSquare(saving: boolean, accessToken: string) {
  return !saving && Boolean(accessToken);
}

function SquareConnectionFeedback({
  checking,
  configured,
  error,
  hasError,
}: {
  checking: boolean;
  configured: boolean | undefined;
  error: string | undefined;
  hasError: boolean;
}) {
  const status = configured ? 'Square connected' : 'Square disconnected';
  return (
    <>
      <p role="status" {...stylex.props(settingsPanelStyles.hint)}>
        {checking ? 'Checking Square connection…' : configured !== undefined && status}
      </p>
      {hasError && (
        <p role="alert" {...stylex.props(styles.feedback, styles.error)}>
          {error}
        </p>
      )}
    </>
  );
}
