import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {relative} from 'node:path';

import {root} from './workspace.ts';

const workspaceSource = /^packages[/\\][^/\\]+[/\\]src[/\\]/;

interface Position {
  line?: number;
  column?: number | null;
}

interface Range {
  start: Position;
  end: Position;
}

interface FunctionRange {
  decl: Range;
  loc: Range;
}

interface BranchRange {
  type: string;
  loc: Range;
  locations: Range[];
}

interface CoverageEntry {
  fnMap: Record<string, FunctionRange>;
  f: Record<string, number>;
  branchMap: Record<string, BranchRange>;
  b: Record<string, number[]>;
}

function positionKey({line, column}: Position) {
  return line == null || column == null ? null : JSON.stringify([line, column]);
}

function functionBodyKey({start: {line, column}, end}: Range, lines: string[]) {
  if (line == null || column == null) {
    return null;
  }

  // Source maps can point at the opening brace or immediately after it.
  const afterBrace = lines[line - 1]?.[column - 1] === '{';
  return JSON.stringify([
    'body',
    line,
    column - Number(afterBrace),
    end.line,
    end.column,
  ]);
}

function mergeRanges<Mapping, Hits>(
  map: Record<string, Mapping>,
  hits: Record<string, Hits>,
  getKeys: (mapping: Mapping) => string[],
  combine: (left: Hits, right: Hits) => Hits
) {
  const retained = new Map<string, string>();
  for (const [id, mapping] of Object.entries(map)) {
    const keys = getKeys(mapping);
    const canonical =
      keys.map(key => retained.get(key)).find(key => key !== undefined) ?? id;
    keys.forEach(key => retained.set(key, canonical));
    if (canonical === id) {
      continue;
    }

    const existing = hits[canonical];
    const additional = hits[id];
    assert(existing !== undefined);
    assert(additional !== undefined);
    hits[canonical] = combine(existing, additional);
    delete map[id];
    delete hits[id];
  }
}

function branchKeys({type, loc, locations}: BranchRange) {
  const start = positionKey(loc.start);
  if (start === null) {
    return [];
  }

  // Only merge when the ordered outcomes identify the same source arms.
  return [JSON.stringify([type, start, locations.map(arm => positionKey(arm.start))])];
}

function mergeFileRanges(entry: CoverageEntry, lines: string[]) {
  mergeRanges(
    entry.fnMap,
    entry.f,
    ({decl, loc}) =>
      [positionKey(decl.start), functionBodyKey(loc, lines)].filter(key => key !== null),
    (left, right) => left + right
  );
  mergeRanges(entry.branchMap, entry.b, branchKeys, (left, right) =>
    left.map((hits, index) => hits + (right[index] ?? 0))
  );
}

export async function mergeCoverageRanges(report: string) {
  const coverage: Record<string, CoverageEntry> = JSON.parse(
    await readFile(report, 'utf8')
  );
  for (const [path, entry] of Object.entries(coverage)) {
    if (!workspaceSource.test(relative(root, path))) {
      continue;
    }

    mergeFileRanges(entry, (await readFile(path, 'utf8')).split('\n'));
  }

  await writeFile(report, JSON.stringify(coverage));
}
