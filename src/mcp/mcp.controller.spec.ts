import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ApiKeyGuard } from '../common/guards/api-key.guard.js';
import { PrPortalService } from '../pr-portal/pr-portal.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { TrackerService } from '../tracker/tracker.service.js';
import { McpController } from './mcp.controller.js';

const KEY = 'test-key-0123456789abcdef';
const ACCEPT = 'application/json, text/event-stream';

describe('POST /mcp', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [McpController],
      providers: [
        { provide: TenantsService, useValue: { list: async () => [{ id: 'herman' }] } },
        { provide: TrackerService, useValue: {} },
        { provide: PrPortalService, useValue: { enabled: false } },
        { provide: ConfigService, useValue: { get: () => [KEY] } },
        {
          provide: APP_GUARD,
          inject: [Reflector, ConfigService],
          useFactory: (r: Reflector, c: ConfigService) => new ApiKeyGuard(r, c as never),
        },
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });

  afterAll(() => app.close());

  const rpc = (body: object, key: string | null = KEY) => {
    const req = request(app.getHttpServer()).post('/mcp').set('accept', ACCEPT);
    return key ? req.set('x-api-key', key).send(body) : req.send(body);
  };

  it('rejects a request without the API key', async () => {
    await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null).expect(401);
  });

  it('initializes, lists the tools and calls one with the API key', async () => {
    const init = await rpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } },
    }).expect(200);
    expect(init.body.result.serverInfo.name).toBe('ircc-tracker');

    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).expect(200);
    expect(list.body.result.tools).toHaveLength(11);

    const call = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_tenants', arguments: {} } }).expect(200);
    expect(JSON.parse(call.body.result.content[0].text)).toEqual([{ id: 'herman' }]);
  });

  it('answers GET with 405', async () => {
    await request(app.getHttpServer()).get('/mcp').set('x-api-key', KEY).expect(405);
  });
});
