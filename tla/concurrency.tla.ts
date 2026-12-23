type Caller = 'new' | 'busy' | 'cleanup' | 'done';
const callers: Record<1 | 2, Caller> = {1: 'new', 2: 'new'};
let control: 'open' | 'draining' | 'protected' = 'open';
let admitted: 0 | 1 | 2 = 0;
let work = 0;

export function ordinary(id: 1 | 2) {
  if (callers[id] !== 'new' || admitted !== 0 || control !== 'open') {
    return;
  }

  admitted = id;
  work++;
  callers[id] = 'busy';
}

export function settle() {
  if (work === 0 || admitted === 0) {
    return;
  }

  work--;
  callers[admitted] = 'cleanup';
}

export function release() {
  if (admitted === 0 || work !== 0) {
    return;
  }

  callers[admitted] = 'done';
  admitted = 0;
}

export function requestLifecycle() {
  if (control === 'open') {
    control = 'draining';
  }
}

export function beginProtectedWork() {
  if (control === 'draining' && admitted === 0) {
    control = 'protected';
  }
}

export function resolveLifecycle() {
  if (control === 'protected') {
    control = 'open';
  }
}

export function exclusive() {
  return work <= 1 && (callers[1] !== 'busy' || callers[2] !== 'busy');
}

export function drainsFirst() {
  return control !== 'protected' || (work === 0 && admitted === 0);
}

export function admissionHasOwner() {
  if (admitted === 0) {
    return work === 0;
  }

  return callers[admitted] === (work ? 'busy' : 'cleanup');
}
