import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { CheckStatus, CheckTrigger } from '../../tracker/entities/check.entity.js';
import type { PrSnapshot } from '../lib/diff.js';

// One check of the Permanent Residence Portal account.
@Entity('pr_portal_checks')
export class PrPortalCheck {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 16 })
  trigger: CheckTrigger;

  @Column({ type: 'varchar', length: 16 })
  status: CheckStatus;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  @Column({ name: 'content_hash', type: 'varchar', length: 64, nullable: true })
  contentHash: string | null;

  // True when this snapshot differs from the previous successful one.
  @Column({ type: 'boolean', default: false })
  changed: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  changes: string[];

  // Set once the email for this check was delivered, or straight away when there was nothing to
  // send. Later checks compare against the latest check that has it.
  @Column({ name: 'notified_at', type: 'timestamptz', nullable: true })
  notifiedAt: Date | null;

  // The cases and their documents exactly as the portal returned them.
  @Column({ type: 'jsonb', nullable: true, select: false })
  snapshot: PrSnapshot | null;
}
