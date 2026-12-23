type Selection = 'none' | 'A' | 'B';
let phase: 'idle' | 'opening' | 'writing' | 'abort' | 'failed' | 'committed' = 'idle';
let previous: Selection = 'none';
let settings: Selection = 'none';
let selected: Selection = 'none';
let active: Selection = 'none';
let lease = true;
let restoring = false;
let candidate = false;

export function begin(hasPrevious: boolean, restore: boolean) {
  if (phase !== 'idle') {
    return;
  }

  previous = hasPrevious ? 'A' : 'none';
  settings = previous;
  selected = previous;
  active = previous;
  restoring = restore;
  phase = 'opening';
}

export function openCandidate(ok: boolean) {
  if (phase === 'opening') {
    candidate = ok;
    phase = ok && lease ? 'writing' : 'abort';
  }
}

export function replaceDocument() {
  if (lease && (phase === 'opening' || phase === 'writing')) {
    lease = false;
  }
}

export function persistSettings(ok: boolean) {
  if (phase !== 'writing') {
    return;
  }

  if (!ok) {
    phase = 'abort';
    return;
  }

  settings = 'B';
  if (!lease) {
    settings = selected;
    phase = 'abort';
    return;
  }

  selected = 'B';
  active = 'B';
  phase = 'committed';
}

export function abort() {
  if (phase !== 'abort') {
    return;
  }

  if (restoring) {
    candidate = false;
  }

  phase = 'failed';
}

export function failedSwitchKeepsSelection() {
  return phase !== 'failed' || (selected === previous && active === previous);
}

export function failedSwitchKeepsSettings() {
  return phase !== 'failed' || settings === previous;
}

export function committedSelectionAgrees() {
  return phase !== 'committed' || (lease && selected === settings && active === selected);
}

export function failedRestoreRemovesCandidate() {
  return phase !== 'failed' || !restoring || !candidate;
}
