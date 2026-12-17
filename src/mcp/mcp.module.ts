import { Module } from '@nestjs/common';
import { PrPortalModule } from '../pr-portal/pr-portal.module.js';
import { TenantsModule } from '../tenants/tenants.module.js';
import { TrackerModule } from '../tracker/tracker.module.js';
import { McpController } from './mcp.controller.js';

@Module({
  imports: [TenantsModule, TrackerModule, PrPortalModule],
  controllers: [McpController],
})
export class McpModule {}
