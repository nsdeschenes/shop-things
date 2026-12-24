let dirty = true;
let phase: 'confirm' | 'schedule' | 'waiting' | 'cancelled' | 'error' | 'success' =
  'confirm';

export function confirm(approved: boolean) {
  if (phase === 'confirm') {
    phase = approved ? 'schedule' : 'cancelled';
  }
}

export function schedule(result: 'throws' | 'void' | 'promise') {
  if (phase !== 'schedule') {
    return;
  }

  if (result === 'throws') {
    phase = 'error';
    return;
  }

  if (result === 'void') {
    dirty = false;
  }

  phase = result === 'promise' ? 'waiting' : 'success';
}

export function settlePromise(ok: boolean) {
  if (phase !== 'waiting') {
    return;
  }

  if (ok) {
    dirty = false;
  }

  phase = ok ? 'success' : 'error';
}

export function failedReloadKeepsDraft() {
  return (phase !== 'error' && phase !== 'cancelled') || dirty;
}
