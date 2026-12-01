import * as stylex from '@stylexjs/stylex';
import {useQuery} from '@tanstack/react-query';
import {useState, useSyncExternalStore} from 'react';

import type {Application} from '../../application/controller';
import {squareAppointmentsKey, squareStatusOptions} from '../../application/square';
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
  },
  form: {gap: 12, display: 'grid', maxWidth: 640},
  actions: {gap: 8, display: 'flex', flexWrap: 'wrap'},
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
  const connected = connection.data?.configured === true;
  const connectionStatus = connected ? 'Square connected' : 'Square disconnected';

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
    <section {...stylex.props(styles.section)}>
      <h2>Square Appointments</h2>
      <p>
        Use a production access token from your Square Developer Console to view booked
        appointments.
      </p>
      {live ? (
        <>
          <form
            {...stylex.props(styles.form)}
            onSubmit={event => {
              event.preventDefault();
              if (!saving && token.trim()) {
                void save(token.trim());
              }
            }}
          >
            <label htmlFor="square-access-token">Production access token</label>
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
            <div {...stylex.props(styles.actions)}>
              <Button
                type="submit"
                variant="primary"
                disabled={!token.trim()}
                busy={saving}
              >
                {connected ? 'Replace token' : 'Connect Square'}
              </Button>
              {(connected || connection.isError) && (
                <Button type="button" disabled={saving} onClick={() => void save(null)}>
                  Disconnect
                </Button>
              )}
            </div>
          </form>
          <p role="status">
            {connection.isPending
              ? 'Checking Square connection…'
              : connection.data && connectionStatus}
          </p>
          {(error || connection.error) && (
            <p role="alert" {...stylex.props(styles.error)}>
              {error ?? connection.error?.message}
            </p>
          )}
        </>
      ) : (
        <p>Open the desktop app to connect Square.</p>
      )}
    </section>
  );
}
