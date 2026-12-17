import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotifierService } from '../notify/notifier.service.js';
import { PrPortalCheck } from './entities/pr-portal-check.entity.js';
import { PrPortalClient } from './pr-portal.client.js';
import { PrPortalController } from './pr-portal.controller.js';
import { PrPortalScheduler } from './pr-portal.scheduler.js';
import { PrPortalService } from './pr-portal.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([PrPortalCheck])],
  controllers: [PrPortalController],
  providers: [PrPortalService, PrPortalScheduler, PrPortalClient, NotifierService],
  exports: [PrPortalService],
})
export class PrPortalModule {}
