import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentPrincipal, Principal } from '../shared/auth/current-principal';
import { Roles } from '../shared/auth/roles.decorator';
import { Idempotent } from '../shared/idempotency/idempotent.decorator';
import { BookingDto } from '../shifts/dto/shifts.dto';
import { ConfirmationsService } from './confirmations.service';
import { ConfirmAttendanceDto } from './dto/confirm-attendance.dto';

@ApiTags('confirmations')
@Controller('bookings')
export class ConfirmationsController {
  constructor(private readonly confirmations: ConfirmationsService) {}

  @Post(':bookingId/confirmation')
  @Roles('worker')
  @Idempotent()
  @HttpCode(200)
  @ApiOperation({ summary: 'Answer the evening or morning attendance prompt' })
  @ApiOkResponse({ type: BookingDto })
  async answer(
    @CurrentPrincipal() principal: Principal,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: ConfirmAttendanceDto,
  ): Promise<BookingDto> {
    return this.confirmations.answer(principal.sub, bookingId, dto);
  }
}
