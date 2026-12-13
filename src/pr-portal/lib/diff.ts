import { createHash } from 'node:crypto';

// What the PR portal API returns, kept as-is. Only `id` is relied on; every other field is
// compared generically, so a field this code has never seen still shows up as a change.
export type PrCase = { id: number | string; [key: string]: unknown };

export interface PrSnapshot {
  cases: PrCase[];
  // The documents of each case, keyed by case id.
  documents: Record<string, unknown[]>;
}

type Fields = Record<string, unknown>;

// Key order and the order of list items carry no meaning in the portal's replies.
function stable(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map((item) => [JSON.stringify(stable(item)), stable(item)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Fields)[k])]),
    );
  }
  return value;
}

const json = (value: unknown) => JSON.stringify(stable(value));
const same = (a: unknown, b: unknown) => json(a ?? null) === json(b ?? null);
const isObject = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

export function hashPrSnapshot(s: PrSnapshot): string {
  return createHash('sha256').update(json(s)).digest('hex');
}

// A value as it reads in a sentence: objects and arrays as compact JSON.
function show(value: unknown): string {
  if (value === null || value === undefined) return '(none)';
  return typeof value === 'string' ? value : json(value);
}

// A lookup value such as { id: 2, statusEn: 'Ready for Review', statusFr: '…' }, by its English label.
export function named(value: unknown): string {
  if (isObject(value)) {
    const english = Object.keys(value).filter((k) => k.endsWith('En'));
    for (const key of ['name', ...english, 'en', 'id']) {
      const label = value[key];
      if (typeof label === 'string' || typeof label === 'number') return String(label);
    }
  }
  return show(value);
}

const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);

// How a changed case field reads. Fields not listed here are reported by their own name.
const CASE_FIELDS: Record<string, (from: unknown, to: unknown) => string> = {
  members: (from, to) =>
    count(from) === 0 && count(to) > 0
      ? `an officer was assigned (members: 0 → ${count(to)})`
      : `members changed (${count(from)} → ${count(to)})`,
  status: (from, to) => `status ${named(from)} → ${named(to)}`,
  phase: (from, to) => `phase ${named(from)} → ${named(to)}`,
  officeId: (from, to) => `office ${show(from)} → ${show(to)}`,
  addressApproved: (from, to) => `address approved ${show(from)} → ${show(to)}`,
};

const DOCUMENT_FIELDS: Record<string, (from: unknown, to: unknown) => string> = {
  caseMemberId: (from, to) =>
    (from === null || from === undefined) && to !== null && to !== undefined
      ? `reviewer assigned (caseMemberId ${show(to)})`
      : `caseMemberId ${show(from)} → ${show(to)}`,
};

// One line per top-level field that differs.
function fieldChanges(prev: Fields, next: Fields, wording: typeof CASE_FIELDS): string[] {
  const out: string[] = [];
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    if (same(prev[key], next[key])) continue;
    out.push(wording[key]?.(prev[key], next[key]) ?? `${key} ${show(prev[key])} → ${show(next[key])}`);
  }
  return out;
}

// Documents by id; one without an id is matched by its position in the list.
function keyed(documents: unknown[]): Map<string, Fields> {
  const map = new Map<string, Fields>();
  documents.forEach((doc, index) => {
    const fields = isObject(doc) ? doc : { value: doc };
    const id = fields.id;
    map.set(typeof id === 'string' || typeof id === 'number' ? String(id) : `#${index + 1}`, fields);
  });
  return map;
}

// Human-readable list of what changed between two snapshots. Empty when nothing did.
export function describePrChanges(prev: PrSnapshot, next: PrSnapshot): string[] {
  const out: string[] = [];
  const before = new Map(prev.cases.map((c) => [String(c.id), c]));
  const after = new Map(next.cases.map((c) => [String(c.id), c]));

  for (const [id, current] of after) {
    const old = before.get(id);
    if (!old) {
      out.push(`New case ${id}`);
      continue;
    }
    for (const line of fieldChanges(old, current, CASE_FIELDS)) out.push(`Case ${id}: ${line}`);

    const oldDocs = keyed(prev.documents[id] ?? []);
    const newDocs = keyed(next.documents[id] ?? []);
    for (const [docId, doc] of newDocs) {
      const oldDoc = oldDocs.get(docId);
      if (!oldDoc) {
        out.push(`Case ${id}: new document ${docId}`);
        continue;
      }
      for (const line of fieldChanges(oldDoc, doc, DOCUMENT_FIELDS)) out.push(`Case ${id}, document ${docId}: ${line}`);
    }
    for (const docId of oldDocs.keys()) {
      if (!newDocs.has(docId)) out.push(`Case ${id}: document ${docId} is no longer listed`);
    }
  }
  for (const id of before.keys()) {
    if (!after.has(id)) out.push(`Case ${id} is no longer listed`);
  }
  return out;
}
