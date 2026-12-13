import { Controller, DefaultValuePipe, Get, HttpCode, NotFoundException, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { checksLimit } from '../tracker/tracker.controller.js';
import { PrPortalService } from './pr-portal.service.js';

@ApiTags('pr-portal')
@ApiSecurity('api-key')
@Controller('pr-portal')
export class PrPortalController {
  constructor(private readonly prPortal: PrPortalService) {}

  @Get('status')
  @ApiOperation({ summary: 'Latest cases and documents from the Permanent Residence Portal' })
  status() {
    this.requireEnabled();
    return this.prPortal.latest();
  }

  @Get('checks')
  @ApiOperation({ summary: 'Recent PR portal checks' })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  list(@Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number) {
    this.requireEnabled();
    return this.prPortal.list(checksLimit(limit));
  }

  @Post('check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run a PR portal check now and return it (409 while one is running)' })
  run() {
    return this.prPortal.runCheck('manual');
  }

  private requireEnabled() {
    if (!this.prPortal.enabled) throw new NotFoundException('The PR portal tracker is not configured');
  }
}
