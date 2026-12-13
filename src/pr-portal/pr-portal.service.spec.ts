import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { FindOperator, type Repository } from 'typeorm';
import type { Env } from '../config/env.validation.js';
import type { NotifierService } from '../notify/notifier.service.js';
import type { PrPortalCheck } from './entities/pr-portal-check.entity.js';
import type { PrSnapshot } from './lib/diff.js';
import type { PrPortalClient } from './pr-portal.client.js';
import { PrPortalService } from './pr-portal.service.js';

const PASSWORD = 'hunter2secret';

// In-memory stand-in for Repository<PrPortalCheck>: equality `where`, `order` on startedAt, `take`.
class FakeChecks {
  rows: PrPortalCheck[] = [];
  private nextId = 1;

  create(fields: Partial<PrPortalCheck>): PrPortalCheck {
    return { error: null, changed: false, changes: [], snapshot: null, notifiedAt: null, ...fields } as PrPortalCheck;
  }

  async save(check: PrPortalCheck): Promise<PrPortalCheck> {
    if (!check.id) {
      check.id = `check-${this.nextId++}`;
      this.rows.push(check);
    }
    return check;
  }

  async find(opts: { where?: Record<string, unknown>; take?: number }) {
    const rows = this.rows
      .filter((row) =>
        Object.entries(opts.where ?? {}).every(([k, v]) => {
          const actual = (row as unknown as Record<string, unknown>)[k];
          if (v instanceof FindOperator) {
            // Only Not(IsNull()) is supported.
            if (v.type !== 'not' || v.child?.type !== 'isNull') throw new Error('FakeChecks: unsupported operator');
            return actual !== null && actual !== undefined;
          }
          return actual === v;
        }),
      )
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
    return opts.take === undefined ? rows : rows.slice(0, opts.take);
  }

  async findOne(opts: { where?: Record<string, unknown> }) {
    return (await this.find(opts))[0] ?? null;
  }
}

const snap = (status: string, members: unknown[] = []): PrSnapshot => ({
  cases: [{ id: 1234567, officeId: 4, members, status: { id: 2, name: status }, phase: { id: 2, name: 'Confirmation' } }],
  documents: { '1234567': [{ id: 77, caseMemberId: null }] },
});

function setup(env: Partial<Env> = {}) {
  const checks = new FakeChecks();
  let next: PrSnapshot | Error | Promise<PrSnapshot> = snap('Ready for Review');
  const client = {
    fetchSnapshot: vi.fn(async (_email: string, _password: string) => {
      const result = await next;
      if (result instanceof Error) throw result;
      return structuredClone(result);
    }),
  };
  const notifier = {
    send: vi.fn(async (_to: string[], _subject: string, _text: string) => true),
    adminRecipients: vi.fn(() => ['admin@example.com']),
  };
  const values: Partial<Env> = {
    PR_PORTAL_EMAIL: 'someone@example.com',
    PR_PORTAL_PASSWORD: PASSWORD,
    PR_PORTAL_NOTIFY_TO: 'me@example.com, other@example.com',
    NOTIFY_ERROR_AFTER: 2,
    ...env,
  };
  const service = new PrPortalService(
    checks as unknown as Repository<PrPortalCheck>,
    client as unknown as PrPortalClient,
    notifier as unknown as NotifierService,
    { get: (key: keyof Env) => values[key] } as unknown as ConfigService<Env, true>,
  );
  // Every check starts one minute after the previous one, so their order is unambiguous.
  let clock = new Date('2026-12-13T00:00:00Z').getTime();
  vi.useFakeTimers({ toFake: ['Date'] });
  const run = async (result: PrSnapshot | Error) => {
    next = result;
    vi.setSystemTime((clock += 60_000));
    return service.runCheck('manual');
  };
  const setNext = (result: Promise<PrSnapshot>) => {
    next = result;
  };
  return { service, checks, client, notifier, run, setNext };
}

afterEach(() => vi.useRealTimers());

describe('PrPortalService', () => {
  it('is off without PR_PORTAL_EMAIL and refuses to run', async () => {
    const { service, client } = setup({ PR_PORTAL_EMAIL: '' });
    expect(service.enabled).toBe(false);
    await expect(service.runCheck('manual')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.fetchSnapshot).not.toHaveBeenCalled();
  });

  it('signs in with the configured account', async () => {
    const { run, client } = setup();
    await run(snap('Ready for Review'));
    expect(client.fetchSnapshot).toHaveBeenCalledWith('someone@example.com', PASSWORD);
  });

  it('saves a baseline on the first success and says what it is watching', async () => {
    const { run, notifier, checks } = setup();
    const check = await run(snap('Ready for Review'));
    expect(check).toMatchObject({ status: 'ok', changed: false, changes: [], trigger: 'manual' });
    expect(check.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(checks.rows[0].snapshot).toEqual(snap('Ready for Review'));
    expect(notifier.send).toHaveBeenCalledTimes(1);
    const [to, subject, text] = notifier.send.mock.calls[0];
    expect(to).toEqual(['me@example.com', 'other@example.com']);
    expect(subject).toBe('PR portal tracker is watching 1 case(s)');
    expect(text).toContain('Case 1234567: status Ready for Review, phase Confirmation, office 4, members 0, documents 1');
  });

  it('emails every change with a link to the portal', async () => {
    const { run, notifier } = setup();
    await run(snap('Ready for Review'));
    const check = await run(snap('In Review', [{ id: 9 }]));
    expect(check).toMatchObject({
      status: 'ok',
      changed: true,
      changes: ['Case 1234567: an officer was assigned (members: 0 → 1)', 'Case 1234567: status Ready for Review → In Review'],
    });
    const [, subject, text] = notifier.send.mock.calls[1];
    expect(subject).toBe('PR portal update: Case 1234567: an officer was assigned (members: 0 → 1)');
    expect(text).toContain('• Case 1234567: an officer was assigned (members: 0 → 1)');
    expect(text).toContain('• Case 1234567: status Ready for Review → In Review');
    expect(text).toContain('https://prson-srpel.apps.cic.gc.ca/en/login');
  });

  it('sends nothing when nothing changed', async () => {
    const { run, notifier } = setup();
    await run(snap('Ready for Review'));
    const check = await run(snap('Ready for Review'));
    expect(check).toMatchObject({ status: 'ok', changed: false });
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('compares with the latest successful check, skipping failures', async () => {
    const { run } = setup();
    await run(snap('Ready for Review'));
    await run(snap('In Review'));
    await run(new Error('PR portal GET /v2/cases returned 503'));
    const check = await run(snap('In Review'));
    expect(check.changed).toBe(false);
  });

  it('stores a failure and alerts once when failures reach the threshold', async () => {
    const { run, notifier } = setup();
    await run(snap('Ready for Review'));
    const first = await run(new Error('PR portal GET /v2/cases returned 503'));
    expect(first).toMatchObject({ status: 'error', error: 'PR portal GET /v2/cases returned 503' });
    expect(first.finishedAt).toBeInstanceOf(Date);
    expect(notifier.send).toHaveBeenCalledTimes(1);
    await run(new Error('PR portal sign-in needs an extra step: SMS_MFA'));
    expect(notifier.send).toHaveBeenCalledTimes(2);
    const [to, subject, text] = notifier.send.mock.calls[1];
    expect(to).toEqual(['me@example.com', 'other@example.com', 'admin@example.com']);
    expect(subject).toBe('PR portal tracker: 2 checks in a row failed');
    expect(text).toContain('PR portal sign-in needs an extra step: SMS_MFA');
    await run(new Error('still failing'));
    expect(notifier.send).toHaveBeenCalledTimes(2);
  });

  it('keeps the password out of stored errors and emails', async () => {
    const { run, notifier, checks } = setup({ NOTIFY_ERROR_AFTER: 1 });
    await run(new Error(`request failed for ${PASSWORD}\n    at somewhere`));
    expect(checks.rows[0].error).toBe('request failed for ***');
    expect(JSON.stringify(notifier.send.mock.calls)).not.toContain(PASSWORD);
  });

  it('falls back to NOTIFY_EMAIL_TO when PR_PORTAL_NOTIFY_TO is empty', async () => {
    const { run, notifier } = setup({ PR_PORTAL_NOTIFY_TO: '' });
    await run(snap('Ready for Review'));
    expect(notifier.send.mock.calls[0][0]).toEqual(['admin@example.com']);
  });

  it('refuses a second check while one is running, then runs again afterwards', async () => {
    const { service, setNext, client } = setup();
    let release!: (s: PrSnapshot) => void;
    setNext(new Promise<PrSnapshot>((resolve) => (release = resolve)));
    const first = service.runCheck('schedule');
    await expect(service.runCheck('manual')).rejects.toBeInstanceOf(ConflictException);
    expect(service.running).toBe(true);
    release(snap('Ready for Review'));
    await first;
    expect(service.running).toBe(false);
    expect(client.fetchSnapshot).toHaveBeenCalledTimes(1);
    await expect(service.runCheck('manual')).resolves.toMatchObject({ status: 'ok' });
  });

  it('still records the check when the email cannot be sent', async () => {
    const { run, notifier, service } = setup();
    notifier.send.mockRejectedValueOnce(new Error('useSend down'));
    await expect(run(snap('Ready for Review'))).resolves.toMatchObject({ status: 'ok', notifiedAt: null });
    expect(service.running).toBe(false);
  });

  it.each([
    ['throws', () => Promise.reject(new Error('useSend down'))],
    ['is refused by the mail service', () => Promise.resolve(false)],
  ])('reports a change again on the next check when its email %s', async (_how, failure) => {
    const { run, notifier } = setup();
    await run(snap('Ready for Review'));
    notifier.send.mockImplementationOnce(failure);
    const lost = await run(snap('In Review'));
    expect(lost).toMatchObject({ status: 'ok', changed: true, notifiedAt: null });
    const retry = await run(snap('In Review'));
    expect(retry.changes).toEqual(['Case 1234567: status Ready for Review → In Review']);
    expect(retry.notifiedAt).toBeInstanceOf(Date);
    expect(notifier.send.mock.calls.at(-1)![1]).toBe('PR portal update: Case 1234567: status Ready for Review → In Review');
    // Once delivered, it is not sent a third time.
    const after = await run(snap('In Review'));
    expect(after.changed).toBe(false);
    expect(notifier.send).toHaveBeenCalledTimes(3);
  });

  it('sends the baseline email again when the first one failed', async () => {
    const { run, notifier } = setup();
    notifier.send.mockResolvedValueOnce(false);
    await run(snap('Ready for Review'));
    await run(snap('Ready for Review'));
    expect(notifier.send.mock.calls.map((c) => c[1])).toEqual([
      'PR portal tracker is watching 1 case(s)',
      'PR portal tracker is watching 1 case(s)',
    ]);
  });

  it('marks a check with nothing to send as settled', async () => {
    const { run } = setup();
    await run(snap('Ready for Review'));
    expect((await run(snap('Ready for Review'))).notifiedAt).toBeInstanceOf(Date);
  });

  it('keeps the subject on one line and short', async () => {
    const { run, notifier } = setup();
    await run(snap('Ready for Review'));
    await run({ ...snap('Ready for Review'), cases: [{ ...snap('Ready for Review').cases[0], note: `line one\nline two ${'x'.repeat(400)}` }] });
    const subject = notifier.send.mock.calls[1][1];
    expect(subject).not.toContain('\n');
    expect(subject.length).toBeLessThanOrEqual(160);
    expect(subject.endsWith('…')).toBe(true);
  });

  it('reports the latest status, and 404 before the first success', async () => {
    const { service, run } = setup();
    await expect(service.latest()).rejects.toBeInstanceOf(NotFoundException);
    await run(snap('Ready for Review'));
    await run(snap('In Review'));
    await run(new Error('down'));
    const latest = await service.latest();
    expect(latest.cases).toEqual(snap('In Review').cases);
    expect(latest.documents).toEqual(snap('In Review').documents);
    expect(latest.lastChange).toMatchObject({ changes: ['Case 1234567: status Ready for Review → In Review'] });
    expect(await service.lastSuccessAt()).toEqual(latest.checkedAt);
  });

  it('lists recent checks, newest first', async () => {
    const { service, run } = setup();
    await run(snap('Ready for Review'));
    await run(new Error('down'));
    expect((await service.list(1)).map((c) => c.status)).toEqual(['error']);
    expect(await service.list(10)).toHaveLength(2);
  });
});
