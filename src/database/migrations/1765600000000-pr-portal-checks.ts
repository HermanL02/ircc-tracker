import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PrPortalChecks1765600000000 implements MigrationInterface {
  name = 'PrPortalChecks1765600000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "pr_portal_checks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "trigger" varchar(16) NOT NULL,
        "status" varchar(16) NOT NULL,
        "error" text,
        "started_at" timestamptz NOT NULL,
        "finished_at" timestamptz,
        "content_hash" varchar(64),
        "changed" boolean NOT NULL DEFAULT false,
        "changes" jsonb NOT NULL DEFAULT '[]',
        "snapshot" jsonb
      )
    `);
    await q.query(`CREATE INDEX "pr_portal_checks_started_at_idx" ON "pr_portal_checks" ("started_at" DESC)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "pr_portal_checks"`);
  }
}
