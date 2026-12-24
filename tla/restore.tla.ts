type FileState = 'absent' | 'existing' | 'created';
let phase:
  | 'initial'
  | 'copy'
  | 'rejected'
  | 'chmod'
  | 'journal'
  | 'validate'
  | 'cleanup'
  | 'success'
  | 'failed' = 'initial';
let wal: FileState = 'absent';
let shm: FileState = 'absent';
let main: FileState = 'absent';
let hadWal = false;
let hadShm = false;
let lateWal = false;
let sourceWal = false;
let candidateFailed = false;

export function select(
  targetWal: boolean,
  targetShm: boolean,
  sourceHasWal: boolean,
  mainExists: boolean
) {
  if (phase !== 'initial') {
    return;
  }

  wal = targetWal ? 'existing' : 'absent';
  shm = targetShm ? 'existing' : 'absent';
  hadWal = targetWal;
  hadShm = targetShm;
  sourceWal = sourceHasWal;
  main = mainExists ? 'existing' : 'absent';
  phase = 'copy';
}

export function copyExclusive() {
  if (phase !== 'copy') {
    return;
  }

  if (wal === 'existing' || shm === 'existing' || main === 'existing') {
    phase = 'rejected';
    return;
  }

  main = 'created';
  phase = 'chmod';
}

export function setPermissions(ok: boolean) {
  if (phase === 'chmod') {
    phase = ok ? 'journal' : 'cleanup';
  }
}

export function competingJournalAppears() {
  if (phase === 'journal' && sourceWal && wal === 'absent') {
    wal = 'existing';
    lateWal = true;
  }
}

export function copyJournalExclusive() {
  if (phase !== 'journal') {
    return;
  }

  if (sourceWal && wal === 'existing') {
    phase = 'cleanup';
    return;
  }

  if (sourceWal) {
    wal = 'created';
  }

  phase = 'validate';
}

export function prepareCandidate(ok: boolean) {
  if (phase === 'validate') {
    candidateFailed = !ok;
    phase = ok ? 'success' : 'cleanup';
  }
}

export function cleanup() {
  if (phase !== 'cleanup') {
    return;
  }

  main = 'absent';
  if (candidateFailed) {
    wal = 'absent';
    shm = 'absent';
  }

  phase = 'failed';
}

export function preservePriorFiles() {
  return (!hadWal || wal === 'existing') && (!hadShm || shm === 'existing');
}

export function failedCopyRemoved() {
  return phase !== 'failed' || main === 'absent';
}

export function preserveCompetingJournal() {
  return !lateWal || (wal === 'existing' && phase !== 'success');
}
