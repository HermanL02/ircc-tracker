import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { Env } from '../config/env.validation.js';
import { safeErrorText } from '../ircc/redact.js';
import { NotifierService } from '../notify/notifier.service.js';
import { failureRecipients } from '../notify/recipients.js';
import type { CheckTrigger } from '../tracker/entities/check.entity.js';
import { PrPortalCheck } from './entities/pr-portal-check.entity.js';
import { describePrChanges, hashPrSnapshot, named, type PrSnapshot } from './lib/diff.js';
import { PrPortalClient } from './pr-portal.client.js';

const PORTAL_URL = 'https://prson-srpel.apps.cic.gc.ca/en/login';

// Checks one Permanent Residence Portal account and emails what changed since the last
// successful check. Off unless PR_PORTAL_EMAIL is set.
@Injectable()
export class PrPortalService {
  private readonly logger = new Logger(PrPortalService.name);
  private inFlight = false;

  constructor(
    @InjectRepository(PrPortalCheck)
    private readonly checks: Repository<PrPortalCheck>,
    private readonly client: PrPortalClient,
    private readonly notifier: NotifierService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get enabled(): boolean {
    return !!this.config.get('PR_PORTAL_EMAIL', { infer: true });
  }

  get running(): boolean {
    return this.inFlight;
  }

  // Signs in, reads the cases and compares them with the last successful check.
  // One at a time: a second call while a check is running is refused.
  async runCheck(trigger: CheckTrigger): Promise<PrPortalCheck> {
    if (!this.enabled) throw new NotFoundException('The PR portal tracker is not configured');
    if (this.inFlight) throw new ConflictException('A PR portal check is already running');
    this.inFlight = true;
    try {
      return await this.check(trigger);
    } finally {
      this.inFlight = false;
    }
  }

  async latest() {
    const check = await this.latestOk();
    if (!check?.snapshot) throw new NotFoundException('No successful check yet');
    return {
      checkedAt: check.finishedAt,
      cases: check.snapshot.cases,
      documents: check.snapshot.documents,
      lastChange: await this.checks.findOne({ where: { status: 'ok', changed: true }, order: { startedAt: 'DESC' } }),
    };
  }

  // When the last successful check finished, or null if there has never been one.
  async lastSuccessAt(): Promise<Date | null> {
    const last = await this.checks.findOne({ where: { status: 'ok' }, order: { startedAt: 'DESC' } });
    return last?.finishedAt ?? null;
  }

  list(limit: number) {
    return this.checks.find({ where: {}, order: { startedAt: 'DESC' }, take: limit });
  }

  private async check(trigger: CheckTrigger): Promise<PrPortalCheck> {
    const password = this.config.get('PR_PORTAL_PASSWORD', { infer: true });
    const check = await this.checks.save(this.checks.create({ trigger, status: 'running', startedAt: new Date() }));
    let snapshot: PrSnapshot;
    let previous: PrSnapshot | null;
    let changes: string[];
    try {
      snapshot = await this.client.fetchSnapshot(this.config.get('PR_PORTAL_EMAIL', { infer: true }), password);
      previous = (await this.latestOk())?.snapshot ?? null;
      changes = previous ? describePrChanges(previous, snapshot) : [];
      Object.assign(check, {
        status: 'ok',
        finishedAt: new Date(),
        contentHash: hashPrSnapshot(snapshot),
        changed: changes.length > 0,
        changes,
        snapshot,
      });
      await this.checks.save(check);
    } catch (e) {
      // First line only, with the password masked, before it is stored, logged or emailed.
      const error = safeErrorText((e as Error).message, [password]);
      Object.assign(check, { status: 'error', finishedAt: new Date(), error });
      await this.checks.save(check);
      this.logger.error(`PR portal check ${check.id} failed: ${error}`);
      await this.email(() => this.alertOnRepeatedFailures());
      return check;
    }

    this.logger.log(
      `PR portal check ${check.id}: ${changes.length ? `${changes.length} change(s)` : previous ? 'no changes' : 'baseline saved'}`,
    );
    if (!previous) {
      await this.email(() =>
        this.notifier.send(
          this.recipients(),
          `PR portal tracker is watching ${snapshot.cases.length} case(s)`,
          this.body(snapshot, ['Baseline saved. You will get an email when anything changes.']),
        ),
      );
    } else if (changes.length) {
      await this.email(() => this.notifier.send(this.recipients(), `PR portal update: ${changes[0]}`, this.body(snapshot, changes)));
    }
    return check;
  }

  // The latest successful check with its snapshot (which is not selected by default).
  private latestOk(): Promise<PrPortalCheck | null> {
    return this.checks.findOne({
      select: { id: true, finishedAt: true, snapshot: true },
      where: { status: 'ok' },
      order: { startedAt: 'DESC' },
    });
  }

  // PR_PORTAL_NOTIFY_TO, or the admin recipients (NOTIFY_EMAIL_TO) when it is empty.
  private recipients(): string[] {
    const own = this.config
      .get('PR_PORTAL_NOTIFY_TO', { infer: true })
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return own.length ? own : this.notifier.adminRecipients();
  }

  // The check is already stored; a mail failure must not turn it into a failed check.
  private async email(send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (e) {
      this.logger.error(`PR portal email failed: ${(e as Error).message.split('\n')[0]}`);
    }
  }

  // Email once when failures reach the threshold, not on every failed run.
  private async alertOnRepeatedFailures(): Promise<void> {
    const threshold = this.config.get('NOTIFY_ERROR_AFTER', { infer: true });
    const recent = await this.checks.find({ where: {}, order: { startedAt: 'DESC' }, take: threshold + 1 });
    const failing = recent.slice(0, threshold);
    const justCrossed =
      failing.length === threshold && failing.every((c) => c.status === 'error') && recent[threshold]?.status !== 'error';
    if (!justCrossed) return;
    await this.notifier.send(
      failureRecipients(this.recipients(), this.notifier.adminRecipients()),
      `PR portal tracker: ${threshold} checks in a row failed`,
      `The last ${threshold} checks failed.\n\nLatest error:\n${failing[0].error}`,
    );
  }

  private body(s: PrSnapshot, lines: string[]): string {
    const name = named;
    const cases = s.cases.map((c) => {
      const members = Array.isArray(c.members) ? c.members.length : 0;
      const documents = s.documents[String(c.id)]?.length ?? 0;
      return `Case ${c.id}: status ${name(c.status)}, phase ${name(c.phase)}, office ${name(c.officeId)}, members ${members}, documents ${documents}`;
    });
    return [
      ...lines.map((l) => `• ${l}`),
      '',
      ...cases,
      '',
      PORTAL_URL,
      '',
      '--- Latest cases ---',
      JSON.stringify(s.cases, null, 2),
      '',
      '--- Latest documents ---',
      JSON.stringify(s.documents, null, 2),
    ].join('\n');
  }
}
