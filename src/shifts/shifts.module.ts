import { Module } from '@nestjs/common';

import { ShiftsController } from './shifts.controller';
import { ShiftsService } from './shifts.service';

/** Read model for the worker's Home screen: offers and bookings in one call. */
@Module({
  controllers: [ShiftsController],
  providers: [ShiftsService],
  exports: [ShiftsService],
})
export class ShiftsModule {}
