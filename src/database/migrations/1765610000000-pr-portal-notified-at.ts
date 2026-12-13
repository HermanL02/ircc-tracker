import type { MigrationInterface, QueryRunner } from 'typeorm';

// When the email for a check was delivered (or the check had nothing to send). Change detection
// compares against the last check that has it, so a change whose email failed is reported again.
export class PrPortalNotifiedAt1765610000000 implements MigrationInterface {
  name = 'PrPortalNotifiedAt1765610000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "pr_portal_checks" ADD "notified_at" timestamptz`);
    // Checks made before this column existed were emailed at the time.
    await q.query(`UPDATE "pr_portal_checks" SET "notified_at" = "finished_at" WHERE "status" = 'ok'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "pr_portal_checks" DROP COLUMN "notified_at"`);
  }
}
