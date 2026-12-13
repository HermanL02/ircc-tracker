import { describePrChanges, hashPrSnapshot, type PrSnapshot } from './diff.js';

const ID = 1234567;
const baseCase = {
  id: ID,
  officeId: 4,
  members: [] as unknown[],
  status: { id: 2, name: 'Ready for Review' } as unknown,
  phase: { id: 2, name: 'Confirmation' } as unknown,
  addressApproved: null as unknown,
  submittedAt: '2026-11-27T15:51:00Z',
};
const baseDoc = { id: 77, caseMemberId: null as unknown, documentApproved: null as unknown, isComplete: null as unknown };

const snap = (c: Record<string, unknown> = {}, docs: unknown[] = [baseDoc]): PrSnapshot => ({
  cases: [{ ...baseCase, ...c }],
  documents: { [ID]: docs },
});
const changes = (c: Record<string, unknown>, docs?: unknown[]) => describePrChanges(snap(), snap(c, docs));

describe('describePrChanges', () => {
  it('reports nothing for identical snapshots', () => {
    expect(describePrChanges(snap(), snap())).toEqual([]);
  });

  it('ignores key order, in the diff and in the hash', () => {
    const reordered: PrSnapshot = { documents: { [ID]: [{ isComplete: null, documentApproved: null, caseMemberId: null, id: 77 }] }, cases: [Object.fromEntries(Object.entries(baseCase).reverse()) as PrSnapshot['cases'][number]] };
    expect(describePrChanges(snap(), reordered)).toEqual([]);
    expect(hashPrSnapshot(reordered)).toBe(hashPrSnapshot(snap()));
  });

  it('ignores the order of items in a list, in the diff and in the hash', () => {
    const before = snap({ rejectionReasons: [{ id: 1 }, { id: 2 }], caseMetadata: { tags: ['a', 'b'] } });
    const after = snap({ rejectionReasons: [{ id: 2 }, { id: 1 }], caseMetadata: { tags: ['b', 'a'] } });
    expect(describePrChanges(before, after)).toEqual([]);
    expect(hashPrSnapshot(after)).toBe(hashPrSnapshot(before));
  });

  it('hashes different snapshots differently', () => {
    expect(hashPrSnapshot(snap({ officeId: 7 }))).not.toBe(hashPrSnapshot(snap()));
  });

  it('says an officer was assigned when members stops being empty', () => {
    expect(changes({ members: [{ id: 9 }] })).toEqual([`Case ${ID}: an officer was assigned (members: 0 → 1)`]);
  });

  it('reports other member changes by count', () => {
    expect(describePrChanges(snap({ members: [{ id: 9 }] }), snap({ members: [{ id: 9 }, { id: 10 }] }))).toEqual([
      `Case ${ID}: members changed (1 → 2)`,
    ]);
  });

  it('reports a status change by name', () => {
    expect(changes({ status: { id: 3, name: 'In Review' } })).toEqual([`Case ${ID}: status Ready for Review → In Review`]);
  });

  it('uses the English label the portal really sends (statusEn, phaseEn)', () => {
    const before = snap({ status: { id: 2, statusEn: 'Ready for Review', statusFr: 'x' }, phase: { id: 2, phaseEn: 'Confirmation', phaseFr: 'x' } });
    const after = snap({ status: { id: 5, statusEn: 'Approved', statusFr: 'y' }, phase: { id: 3, phaseEn: 'Renewal', phaseFr: 'y' } });
    expect(describePrChanges(before, after)).toEqual([`Case ${ID}: status Ready for Review → Approved`, `Case ${ID}: phase Confirmation → Renewal`]);
  });

  it('reports a status given as a plain string', () => {
    expect(describePrChanges(snap({ status: 'A' }), snap({ status: 'B' }))).toEqual([`Case ${ID}: status A → B`]);
  });

  it('reports a status that appears where there was none', () => {
    expect(describePrChanges(snap({ status: null }), snap())).toEqual([`Case ${ID}: status (none) → Ready for Review`]);
  });

  it('reports a phase change by name', () => {
    expect(changes({ phase: { id: 3, name: 'Decision' } })).toEqual([`Case ${ID}: phase Confirmation → Decision`]);
  });

  it('reports an office change', () => {
    expect(changes({ officeId: 7 })).toEqual([`Case ${ID}: office 4 → 7`]);
  });

  it('reports the address review', () => {
    expect(changes({ addressApproved: true })).toEqual([`Case ${ID}: address approved (none) → true`]);
  });

  it('reports an unknown field by name, with objects as JSON', () => {
    expect(changes({ someNewField: { a: 1 } })).toEqual([`Case ${ID}: someNewField (none) → {"a":1}`]);
  });

  it('reports a nested unknown difference once, at the top-level field', () => {
    const before = snap({ extra: { name: 'Same', deep: { x: 1, y: 1 } } });
    const after = snap({ extra: { name: 'Same', deep: { x: 2, y: 2 } } });
    expect(describePrChanges(before, after)).toEqual([
      `Case ${ID}: extra {"deep":{"x":1,"y":1},"name":"Same"} → {"deep":{"x":2,"y":2},"name":"Same"}`,
    ]);
  });

  it('reports a reviewer taking a document', () => {
    expect(changes({}, [{ ...baseDoc, caseMemberId: 12 }])).toEqual([`Case ${ID}, document 77: reviewer assigned (caseMemberId 12)`]);
  });

  it('reports document review fields', () => {
    expect(changes({}, [{ ...baseDoc, documentApproved: false, isComplete: true }])).toEqual([
      `Case ${ID}, document 77: documentApproved (none) → false`,
      `Case ${ID}, document 77: isComplete (none) → true`,
    ]);
  });

  it('reports new and removed documents', () => {
    expect(changes({}, [baseDoc, { ...baseDoc, id: 78 }])).toEqual([`Case ${ID}: new document 78`]);
    expect(changes({}, [])).toEqual([`Case ${ID}: document 77 is no longer listed`]);
  });

  it('matches documents without an id by position', () => {
    const before = snap({}, [{ documentApproved: null }]);
    const after = snap({}, [{ documentApproved: true }]);
    expect(describePrChanges(before, after)).toEqual([`Case ${ID}, document #1: documentApproved (none) → true`]);
  });

  it('reports a new case', () => {
    const after: PrSnapshot = { cases: [...snap().cases, { id: 7654321 }], documents: { [ID]: [baseDoc], 7654321: [] } };
    expect(describePrChanges(snap(), after)).toEqual(['New case 7654321']);
  });

  it('reports a case that is no longer listed, including when the list is empty', () => {
    expect(describePrChanges(snap(), { cases: [], documents: {} })).toEqual([`Case ${ID} is no longer listed`]);
  });

  it('copes with a case whose documents are missing from one snapshot', () => {
    expect(describePrChanges({ cases: snap().cases, documents: {} }, snap())).toEqual([`Case ${ID}: new document 77`]);
  });
});
