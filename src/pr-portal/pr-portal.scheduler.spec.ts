import type { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import type { Env } from '../config/env.validation.js';
import { PrPortalController } from './pr-portal.controller.js';
import { PrPortalScheduler } from './pr-portal.scheduler.js';
import type { PrPortalService } from './pr-portal.service.js';

function setup(opts: { enabled?: boolean; lastSuccess?: Date | null; env?: Partial<Env> } = {}) {
  const service = {
    enabled: opts.enabled ?? true,
    runCheck: vi.fn(async () => ({ status: 'ok' })),
    lastSuccessAt: vi.fn(async () => opts.lastSuccess ?? null),
    latest: vi.fn(async () => ({ cases: [] })),
    list: vi.fn(async (_limit: number) => []),
  };
  const values: Partial<Env> = { PR_PORTAL_CRON: '7 * * * *', CHECK_TIMEZONE: 'America/Halifax', CHECK_ON_BOOT: false, ...opts.env };
  const registry = new SchedulerRegistry();
  const scheduler = new PrPortalScheduler(
    service as unknown as PrPortalService,
    registry,
    { get: (key: keyof Env) => values[key] } as unknown as ConfigService<Env, true>,
  );
  return { service, registry, scheduler, controller: new PrPortalController(service as unknown as PrPortalService) };
}

describe('PrPortalScheduler', () => {
  it('registers no job when the tracker is not configured', () => {
    const { scheduler, registry } = setup({ enabled: false });
    scheduler.onApplicationBootstrap();
    expect(registry.getCronJobs().size).toBe(0);
    scheduler.onApplicationShutdown();
  });

  it('registers the cron job when configured and stops it on shutdown', () => {
    const { scheduler, registry } = setup();
    scheduler.onApplicationBootstrap();
    const job = registry.getCronJob('pr-portal-check');
    expect(job.isActive).toBe(true);
    scheduler.onApplicationShutdown();
    expect(job.isActive).toBe(false);
  });

  it('runs a start-up check when there has been no success in the last hour', async () => {
    const { scheduler, service } = setup({ lastSuccess: new Date(Date.now() - 2 * 60 * 60 * 1000) });
    await scheduler.bootCheck();
    expect(service.runCheck).toHaveBeenCalledWith('boot');
  });

  it('skips the start-up check after a recent success', async () => {
    const { scheduler, service } = setup({ lastSuccess: new Date(Date.now() - 5 * 60 * 1000) });
    await scheduler.bootCheck();
    expect(service.runCheck).not.toHaveBeenCalled();
  });

  it('does not throw when a scheduled check is refused', async () => {
    const { scheduler, service } = setup();
    service.runCheck.mockRejectedValueOnce(new Error('A PR portal check is already running'));
    await expect(scheduler.run('schedule')).resolves.toBeUndefined();
  });
});

describe('PrPortalController', () => {
  it('answers 404 on the read routes when the tracker is not configured', () => {
    const { controller, service } = setup({ enabled: false });
    expect(() => controller.status()).toThrow('The PR portal tracker is not configured');
    expect(() => controller.list(20)).toThrow('The PR portal tracker is not configured');
    expect(service.latest).not.toHaveBeenCalled();
  });

  it('clamps the list limit and runs a manual check', async () => {
    const { controller, service } = setup();
    await controller.list(5000);
    expect(service.list).toHaveBeenCalledWith(200);
    await controller.run();
    expect(service.runCheck).toHaveBeenCalledWith('manual');
  });
});
