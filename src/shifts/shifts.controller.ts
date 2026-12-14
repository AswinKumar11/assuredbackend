import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentPrincipal, Principal } from '../shared/auth/current-principal';
import { Roles } from '../shared/auth/roles.decorator';
import { ShiftsResponse } from './dto/shifts.dto';
import { ShiftsService } from './shifts.service';

@ApiTags('shifts')
@Controller('shifts')
export class ShiftsController {
  constructor(private readonly shifts: ShiftsService) {}

  @Get()
  @Roles('worker')
  @ApiOperation({ summary: 'Offers awaiting a reply and booked shifts from today onward' })
  @ApiOkResponse({ type: ShiftsResponse })
  async list(@CurrentPrincipal() principal: Principal): Promise<ShiftsResponse> {
    return this.shifts.list(principal.sub);
  }
}
