import { All, Controller, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { PrPortalService } from '../pr-portal/pr-portal.service.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { TrackerService } from '../tracker/tracker.service.js';
import { registerTools } from './mcp.tools.js';

// Remote MCP endpoint (Streamable HTTP, stateless: a fresh server and transport per request).
// Protected by the global ApiKeyGuard like every other route.
@ApiExcludeController()
@Controller('mcp')
export class McpController {
  constructor(
    @Inject(TenantsService) private readonly tenants: TenantsService,
    @Inject(TrackerService) private readonly tracker: TrackerService,
    @Inject(PrPortalService) private readonly prPortal: PrPortalService,
  ) {}

  @Post()
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    const server = new McpServer({ name: 'ircc-tracker', version: '1.0.0' });
    registerTools(server, { tenants: this.tenants, tracker: this.tracker, prPortal: this.prPortal });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  // Stateless server: no SSE stream to open (GET) and no session to end (DELETE).
  @All()
  notAllowed(@Res() res: Response): void {
    res.status(405).set('allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  }
}
