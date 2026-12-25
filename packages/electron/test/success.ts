export function success<T>(
  result:
    | {status: 'success'; value: T}
    | {status: 'cancelled'}
    | {status: 'error'; error: unknown}
): T {
  if (result.status !== 'success') {
    throw new Error(`Expected success: ${JSON.stringify(result)}`);
  }

  return result.value;
}
