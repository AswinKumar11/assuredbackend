import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentPrincipal, Principal } from '../shared/auth/current-principal';
import { Roles } from '../shared/auth/roles.decorator';
import { Idempotent } from '../shared/idempotency/idempotent.decorator';
import { UpdateWorkerProfileDto, WorkerProfileResponse } from './dto/worker-profile.dto';
import { HistoryQuery, HistoryResponse } from './dto/history.dto';
import { WorkerHistoryService } from './history.service';
import { WorkersService } from './workers.service';

@ApiTags('workers')
@Controller('workers')
export class WorkersController {
  constructor(
    private readonly workers: WorkersService,
    private readonly history: WorkerHistoryService,
  ) {}

  /** `me` rather than an id in the path: a worker may only address themselves. */
  @Get('me')
  @Roles('worker')
  @ApiOperation({ summary: 'Fetch the signed-in worker profile' })
  @ApiOkResponse({ type: WorkerProfileResponse })
  async getMe(@CurrentPrincipal() principal: Principal): Promise<WorkerProfileResponse> {
    return this.workers.getProfile(principal.sub);
  }

  @Get('me/history')
  @Roles('worker')
  @ApiOperation({ summary: 'Past shifts, newest first, cursor-paged' })
  @ApiOkResponse({ type: HistoryResponse })
  async getHistory(
    @CurrentPrincipal() principal: Principal,
    @Query() query: HistoryQuery,
  ): Promise<HistoryResponse> {
    return this.history.list(principal.sub, query);
  }

  @Patch('me')
  @Roles('worker')
  @Idempotent()
  @ApiOperation({ summary: 'Create or update the signed-in worker profile' })
  @ApiOkResponse({ type: WorkerProfileResponse })
  async updateMe(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: UpdateWorkerProfileDto,
  ): Promise<WorkerProfileResponse> {
    return this.workers.updateProfile(principal.sub, dto);
  }
}
