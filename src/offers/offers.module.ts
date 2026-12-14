import { Module } from '@nestjs/common';

import { BookingsModule } from '../bookings/bookings.module';
import { ShiftsModule } from '../shifts/shifts.module';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';

@Module({
  imports: [BookingsModule, ShiftsModule],
  controllers: [OffersController],
  providers: [OffersService],
})
export class OffersModule {}
