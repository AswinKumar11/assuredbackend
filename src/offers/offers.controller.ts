import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentPrincipal, Principal } from '../shared/auth/current-principal';
import { Roles } from '../shared/auth/roles.decorator';
import { Idempotent } from '../shared/idempotency/idempotent.decorator';
import { BookingDto } from '../shifts/dto/shifts.dto';
import { DeclineOfferDto } from './dto/decline-offer.dto';
import { OffersService } from './offers.service';

@ApiTags('offers')
@Controller('offers')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Post(':offerId/accept')
  @Roles('worker')
  @Idempotent()
  @HttpCode(200)
  @ApiOperation({ summary: 'Accept an offer; answers with the new booking, venue included' })
  @ApiOkResponse({ type: BookingDto })
  async accept(
    @CurrentPrincipal() principal: Principal,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ): Promise<BookingDto> {
    return this.offers.accept(principal.sub, offerId);
  }

  @Post(':offerId/decline')
  @Roles('worker')
  @Idempotent()
  @HttpCode(204)
  @ApiOperation({ summary: 'Decline an offer, with or without a reason' })
  @ApiNoContentResponse()
  async decline(
    @CurrentPrincipal() principal: Principal,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: DeclineOfferDto,
  ): Promise<void> {
    await this.offers.decline(principal.sub, offerId, dto.reasonCode);
  }
}
