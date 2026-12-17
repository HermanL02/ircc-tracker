import { setTimeout as sleep } from 'node:timers/promises';
import { HttpException } from '@nestjs/common';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { PrPortalService } from '../pr-portal/pr-portal.service.js';
import { tenantCreateSchema, tenantUpdateSchema } from '../tenants/tenant.schema.js';
import type { TenantsService } from '../tenants/tenants.service.js';
import { checksLimit } from '../tracker/tracker.controller.js';
import type { TrackerService } from '../tracker/tracker.service.js';

export interface McpDeps {
  tenants: Pick<TenantsService, 'list' | 'get' | 'create' | 'update'>;
  tracker: Pick<TrackerService, 'enqueue' | 'latest' | 'list' | 'findOne'>;
  prPortal: Pick<PrPortalService, 'enabled' | 'latest' | 'list' | 'runCheck'>;
}

export interface McpToolOptions {
  /** How often run_check looks for the finished check. */
  pollMs?: number;
  /** How long run_check waits before answering "queued-or-running". */
  waitMs?: number;
}

const ok = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value ?? null, null, 2) }],
});

const fail = (e: unknown): CallToolResult => {
  const message =
    e instanceof HttpException ? JSON.stringify(e.getResponse()) : e instanceof Error ? e.message : String(e);
  return { isError: true, content: [{ type: 'text', text: message }] };
};

// Every tool body goes through this, so service exceptions become tool errors, not protocol errors.
const tool =
  <A>(fn: (args: A) => Promise<unknown>) =>
  async (args: A): Promise<CallToolResult> => {
    try {
      return ok(await fn(args));
    } catch (e) {
      return fail(e);
    }
  };

const limit = z.number().int().min(1).max(200).default(20).describe('How many checks, newest first (1-200)');
const tenantId = z.string().describe('Tenant id, e.g. "herman"');

export function registerTools(server: McpServer, deps: McpDeps, opts: McpToolOptions = {}): void {
  const { tenants, tracker, prPortal } = deps;
  const pollMs = opts.pollMs ?? 2000;
  const waitMs = opts.waitMs ?? 120_000;

  const requirePrPortal = () => {
    if (!prPortal.enabled) throw new Error('The PR portal tracker is not configured');
  };

  server.registerTool(
    'list_tenants',
    { description: 'All tracked GCKey applications (tenants). Credentials are shown only as hasPassword / hasTotpSecret.' },
    tool(() => tenants.list()),
  );

  server.registerTool(
    'get_tenant',
    { description: 'One tenant.', inputSchema: { id: tenantId } },
    tool(({ id }: { id: string }) => tenants.get(id)),
  );

  server.registerTool(
    'create_tenant',
    {
      description:
        'Start tracking an IRCC application signed in with GCKey. Needs the GCKey username, password and ' +
        'authenticator (TOTP) secret or otpauth:// link, plus the lookup form values: surname, given name, ' +
        'UCI (8-10 digits), application number, date of birth (YYYY-MM-DD) and country of birth. ' +
        'The first check sends a "watching your application" email to notifyTo.',
      inputSchema: tenantCreateSchema.shape,
    },
    tool((args: unknown) => tenants.create(tenantCreateSchema.parse(args))),
  );

  server.registerTool(
    'update_tenant',
    {
      description:
        'Change a tenant. Omitted fields, including the password and TOTP secret, stay as they are. ' +
        'Set enabled=false to pause tracking.',
      inputSchema: { id: tenantId, patch: tenantUpdateSchema },
    },
    tool(({ id, patch }: { id: string; patch: unknown }) => tenants.update(id, tenantUpdateSchema.parse(patch))),
  );

  server.registerTool(
    'run_check',
    {
      description:
        'Check a tenant now (ahead of the schedule). With wait=true (default) waits up to 2 minutes and ' +
        'returns the finished check; otherwise returns the queue position.',
      inputSchema: { id: tenantId, wait: z.boolean().default(true) },
    },
    tool(async ({ id, wait }: { id: string; wait: boolean }) => {
      const tenant = await tenants.get(id);
      if (!tenant.enabled) throw new Error(`Tenant ${id} is disabled; enable it with update_tenant first`);
      const requestedAt = Date.now();
      const { position } = tracker.enqueue(id, 'manual', true);
      if (!wait) return { status: 'queued', position };

      const deadline = requestedAt + waitMs;
      while (Date.now() < deadline) {
        await sleep(pollMs);
        const [last] = await tracker.list(id, 1);
        if (last && last.startedAt.getTime() >= requestedAt && last.status !== 'running') {
          return { status: 'finished', check: last };
        }
      }
      return { status: 'queued-or-running', position, hint: 'Call list_checks or get_status in a minute.' };
    }),
  );

  server.registerTool(
    'get_status',
    { description: "A tenant's latest application status, milestones and history.", inputSchema: { id: tenantId } },
    tool(({ id }: { id: string }) => tenants.get(id).then(() => tracker.latest(id))),
  );

  server.registerTool(
    'list_checks',
    { description: "A tenant's recent checks with what changed in each.", inputSchema: { id: tenantId, limit } },
    tool(({ id, limit: n }: { id: string; limit: number }) => tenants.get(id).then(() => tracker.list(id, checksLimit(n)))),
  );

  server.registerTool(
    'get_check',
    {
      description: 'One check by id. The raw IRCC payload (details, history) is included only with raw=true.',
      inputSchema: { checkId: z.guid(), raw: z.boolean().default(false) },
    },
    tool(async ({ checkId, raw }: { checkId: string; raw: boolean }) => {
      const check = await tracker.findOne(checkId);
      if (raw) return check;
      const { details: _details, history: _history, ...lean } = check;
      return lean;
    }),
  );

  server.registerTool(
    'pr_portal_status',
    { description: 'Latest cases and documents from the IRCC Permanent Residence Portal.' },
    tool(async () => {
      requirePrPortal();
      return prPortal.latest();
    }),
  );

  server.registerTool(
    'pr_portal_checks',
    { description: 'Recent Permanent Residence Portal checks with what changed.', inputSchema: { limit } },
    tool(async ({ limit: n }: { limit: number }) => {
      requirePrPortal();
      return prPortal.list(checksLimit(n));
    }),
  );

  server.registerTool(
    'pr_portal_check',
    { description: 'Check the Permanent Residence Portal now and return the result.' },
    tool(() => prPortal.runCheck('manual')),
  );
}
