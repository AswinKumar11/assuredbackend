import { Module } from '@nestjs/common';

import { BookingsModule } from '../bookings/bookings.module';
import { ShiftsModule } from '../shifts/shifts.module';
import { ConfirmationsController } from './confirmations.controller';
import { ConfirmationsService } from './confirmations.service';

/**
 * Worker responses today; scheduling still to build (TRD §4, §10): a dispatch
 * job unique per booking + type, an escalation job guarded by response state,
 * and inbound responses via WhatsApp reply and SMS. A confirmation is a nudge,
 * not a gate — a worker who never responded may still check in validly.
 */
@Module({
  imports: [BookingsModule, ShiftsModule],
  controllers: [ConfirmationsController],
  providers: [ConfirmationsService],
})
export class ConfirmationsModule {}
