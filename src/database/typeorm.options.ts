import type { DataSourceOptions } from 'typeorm';
import { PrPortalCheck } from '../pr-portal/entities/pr-portal-check.entity.js';
import { AppState } from '../tenants/entities/app-state.entity.js';
import { Tenant } from '../tenants/entities/tenant.entity.js';
import { Check } from '../tracker/entities/check.entity.js';
import { CreateChecks1761080000000 } from './migrations/1761080000000-create-checks.js';
import { MultiTenant1763000000000 } from './migrations/1763000000000-multi-tenant.js';
import { PrPortalChecks1765600000000 } from './migrations/1765600000000-pr-portal-checks.js';
import { PrPortalNotifiedAt1765610000000 } from './migrations/1765610000000-pr-portal-notified-at.js';

// Shared by the Nest app and the TypeORM CLI data source.
export function typeormOptions(url: string, ssl: boolean): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    ssl: ssl ? { rejectUnauthorized: false } : false,
    entities: [Check, Tenant, AppState, PrPortalCheck],
    migrations: [CreateChecks1761080000000, MultiTenant1763000000000, PrPortalChecks1765600000000, PrPortalNotifiedAt1765610000000],
    // Never auto-sync the schema in production; migrations run on boot instead.
    synchronize: false,
    migrationsRun: true,
  };
}
