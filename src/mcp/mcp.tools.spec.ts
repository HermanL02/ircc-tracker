import { NotFoundException } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools, type McpDeps } from './mcp.tools.js';

const TENANT = { id: 'herman', name: 'Herman', enabled: true, hasPassword: true, hasTotpSecret: true };

const VALID_TENANT = {
  id: 'herman',
  name: 'Herman',
  gckeyUsername: 'user',
  gckeyPassword: 'pw',
  gckeyTotpSecret: 'JBSWY3DPEHPK3PXP',
  surname: 'Liang',
  givenName: 'Herman',
  uci: '12345678',
  applicationNumber: 'W123',
  dateOfBirth: '1990-01-01',
  countryOfBirth: 'China',
  notifyTo: ['a@example.com'],
};

function fakeDeps() {
  const checks: Array<{ id: string; startedAt: Date; status: string; details?: unknown; history?: unknown }> = [];
  const deps = {
    tenants: {
      list: vi.fn(async () => [TENANT]),
      get: vi.fn(async (id: string) => {
        if (id === TENANT.id) return { ...TENANT };
        if (id === 'off') return { ...TENANT, id: 'off', enabled: false };
        throw new NotFoundException(`Tenant ${id} not found`);
      }),
      create: vi.fn(async (b: { id: string }) => ({ ...TENANT, id: b.id })),
      update: vi.fn(async (id: string, p: object) => ({ ...TENANT, id, ...p })),
    },
    tracker: {
      enqueue: vi.fn(() => ({ position: 1 })),
      latest: vi.fn(async () => ({ appStatus: 'In progress' })),
      list: vi.fn(async () => checks.slice(-1)),
      findOne: vi.fn(async (id: string) => ({ id, status: 'ok', details: { big: 1 }, history: [1] })),
    },
    prPortal: {
      enabled: true,
      latest: vi.fn(async () => ({ cases: [] })),
      list: vi.fn(async () => []),
      runCheck: vi.fn(async () => ({ id: 'p1', status: 'ok' })),
    },
  };
  return { deps, checks };
}

async function connect(deps: unknown, opts = { pollMs: 5, waitMs: 50 }) {
  const server = new McpServer({ name: 'test', version: '0' });
  registerTools(server, deps as McpDeps, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'c', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const json = (r: { content: unknown }) => JSON.parse((r.content as Array<{ text: string }>)[0].text);

describe('MCP tools', () => {
  it('lists the eleven tools, with no delete tool', async () => {
    const client = await connect(fakeDeps().deps);
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'create_tenant',
        'get_check',
        'get_status',
        'get_tenant',
        'list_checks',
        'list_tenants',
        'pr_portal_check',
        'pr_portal_checks',
        'pr_portal_status',
        'run_check',
        'update_tenant',
      ].sort(),
    );
  });

  it('list_tenants returns the public tenants', async () => {
    const client = await connect(fakeDeps().deps);
    const r = await client.callTool({ name: 'list_tenants', arguments: {} });
    expect(json(r as never)).toEqual([TENANT]);
  });

  it('create_tenant passes the normalised body and never echoes secrets', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    const r = await client.callTool({
      name: 'create_tenant',
      arguments: { ...VALID_TENANT, gckeyTotpSecret: 'jbsw y3dp ehpk 3pxp' },
    });
    expect(r.isError).toBeFalsy();
    expect(deps.tenants.create).toHaveBeenCalledWith(expect.objectContaining({ gckeyTotpSecret: 'JBSWY3DPEHPK3PXP', enabled: true }));
    const text = (r.content as Array<{ text: string }>)[0].text;
    expect(text).not.toContain('pw');
  });

  it('create_tenant with a bad UCI is an error and saves nothing', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    const r = await client.callTool({ name: 'create_tenant', arguments: { ...VALID_TENANT, uci: '12' } });
    expect(r.isError).toBe(true);
    expect(deps.tenants.create).not.toHaveBeenCalled();
  });

  it('update_tenant rejects an id in the patch', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    const r = await client.callTool({ name: 'update_tenant', arguments: { id: 'herman', patch: { id: 'x' } } });
    expect(r.isError).toBe(true);
    expect(deps.tenants.update).not.toHaveBeenCalled();
  });

  it('run_check on a disabled or unknown tenant is an error', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    expect((await client.callTool({ name: 'run_check', arguments: { id: 'off' } })).isError).toBe(true);
    expect((await client.callTool({ name: 'run_check', arguments: { id: 'nobody' } })).isError).toBe(true);
    expect(deps.tracker.enqueue).not.toHaveBeenCalled();
  });

  it('run_check waits for the new check to finish', async () => {
    const { deps, checks } = fakeDeps();
    deps.tracker.enqueue.mockImplementation(() => {
      const check = { id: 'c1', startedAt: new Date(), status: 'running' };
      checks.push(check);
      setTimeout(() => (check.status = 'ok'), 15);
      return { position: 1 };
    });
    const client = await connect(deps);
    const r = await client.callTool({ name: 'run_check', arguments: { id: 'herman' } });
    expect(deps.tracker.enqueue).toHaveBeenCalledWith('herman', 'manual', true);
    expect(json(r as never)).toMatchObject({ status: 'finished', check: { id: 'c1', status: 'ok' } });
  });

  it('run_check reports queued-or-running when the wait runs out', async () => {
    const client = await connect(fakeDeps().deps);
    const r = await client.callTool({ name: 'run_check', arguments: { id: 'herman' } });
    expect(r.isError).toBeFalsy();
    expect(json(r as never)).toMatchObject({ status: 'queued-or-running', position: 1 });
  });

  it('run_check with wait=false returns the queue position at once', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    const r = await client.callTool({ name: 'run_check', arguments: { id: 'herman', wait: false } });
    expect(json(r as never)).toEqual({ status: 'queued', position: 1 });
    expect(deps.tracker.list).not.toHaveBeenCalled();
  });

  it('get_check hides the raw payload unless raw is set', async () => {
    const client = await connect(fakeDeps().deps);
    const id = '00000000-0000-0000-0000-000000000001';
    const lean = json((await client.callTool({ name: 'get_check', arguments: { checkId: id } })) as never);
    expect(lean).toEqual({ id, status: 'ok' });
    const raw = json((await client.callTool({ name: 'get_check', arguments: { checkId: id, raw: true } })) as never);
    expect(raw.details).toEqual({ big: 1 });
  });

  it('PR portal tools are errors when the portal is not configured', async () => {
    const { deps } = fakeDeps();
    deps.prPortal.enabled = false;
    const client = await connect(deps);
    for (const name of ['pr_portal_status', 'pr_portal_checks']) {
      expect((await client.callTool({ name, arguments: {} })).isError).toBe(true);
    }
  });

  it('pr_portal_check runs a check and returns it', async () => {
    const { deps } = fakeDeps();
    const client = await connect(deps);
    const r = await client.callTool({ name: 'pr_portal_check', arguments: {} });
    expect(deps.prPortal.runCheck).toHaveBeenCalledWith('manual');
    expect(json(r as never)).toEqual({ id: 'p1', status: 'ok' });
  });
});
