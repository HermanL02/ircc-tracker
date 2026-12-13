import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import type { Env } from '../config/env.validation.js';
import type { CheckTrigger } from '../tracker/entities/check.entity.js';
import { PrPortalService } from './pr-portal.service.js';

const CRON_JOB_NAME = 'pr-portal-check';
const BOOT_CHECK_DELAY_MS = 15_000;
const BOOT_CHECK_SKIP_MS = 60 * 60 * 1000;

// Runs the PR portal check on PR_PORTAL_CRON. Does nothing when the tracker is not configured.
@Injectable()
export class PrPortalScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PrPortalScheduler.name);
  private job: CronJob | null = null;
  private bootTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prPortal: PrPortalService,
    private readonly registry: SchedulerRegistry,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    if (!this.prPortal.enabled) return;
    const cron = this.config.get('PR_PORTAL_CRON', { infer: true });
    const timeZone = this.config.get('CHECK_TIMEZONE', { infer: true });
    const job = CronJob.from({ cronTime: cron, timeZone, onTick: () => void this.run('schedule') });
    this.registry.addCronJob(CRON_JOB_NAME, job);
    job.start();
    this.job = job;
    this.logger.log(`PR portal checks scheduled "${cron}" (${timeZone}), next at ${job.nextDate().toISO()}`);
    if (this.config.get('CHECK_ON_BOOT', { infer: true })) {
      this.bootTimer = setTimeout(() => void this.bootCheck(), BOOT_CHECK_DELAY_MS);
    }
  }

  onApplicationShutdown() {
    void this.job?.stop();
    if (this.bootTimer) clearTimeout(this.bootTimer);
  }

  // Skipped when there was a success in the last hour, so restarts don't sign in again needlessly.
  async bootCheck(): Promise<void> {
    try {
      const last = await this.prPortal.lastSuccessAt();
      if (last && Date.now() - last.getTime() < BOOT_CHECK_SKIP_MS) {
        this.logger.log(`Skipping start-up PR portal check; last success was at ${last.toISOString()}`);
        return;
      }
    } catch (e) {
      this.logger.error(`Start-up PR portal check could not read the last success: ${(e as Error).message}`);
      return;
    }
    await this.run('boot');
  }

  // Failures are stored and alerted on by the service; anything thrown here is only logged.
  async run(trigger: CheckTrigger): Promise<void> {
    try {
      await this.prPortal.runCheck(trigger);
    } catch (e) {
      this.logger.warn(`PR portal check (${trigger}) did not run: ${(e as Error).message}`);
    }
  }
}
