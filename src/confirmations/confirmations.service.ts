import { Injectable } from '@nestjs/common';
import {
  ActorType,
  BookingStatus,
  ConfirmationResponse,
  ConfirmationType,
  RequirementStatus,
} from '@prisma/client';

import { BookingsService } from '../bookings/bookings.service';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../shared/errors/app.exception';
import { ErrorCode } from '../shared/errors/error-codes';
import { BookingDto } from '../shifts/dto/shifts.dto';
import { ShiftsService } from '../shifts/shifts.service';
import { ConfirmAttendanceDto } from './dto/confirm-attendance.dto';

const TYPE_FOR_PROMPT: Record<ConfirmAttendanceDto['prompt'], ConfirmationType> = {
  EVENING: ConfirmationType.DAY_BEFORE,
  MORNING: ConfirmationType.MORNING_OF,
};

const ANSWERABLE: BookingStatus[] = [BookingStatus.ACCEPTED, BookingStatus.CONFIRMED];
const PAST_CONFIRMATION: BookingStatus[] = [
  BookingStatus.CHECKED_IN,
  BookingStatus.CHECKED_OUT,
  BookingStatus.COMPLETED,
];

@Injectable()
export class ConfirmationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly shifts: ShiftsService,
  ) {}

  async answer(
    workerId: string,
    bookingId: string,
    dto: ConfirmAttendanceDto,
  ): Promise<BookingDto> {
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, workerId },
      include: { requirement: { select: { status: true } } },
    });
    if (!booking) throw new AppException(ErrorCode.NOT_FOUND, 'Booking not found');

    if (
      booking.status === BookingStatus.CANCELLED_BY_OPS ||
      booking.requirement.status === RequirementStatus.CANCELLED
    ) {
      throw new AppException(ErrorCode.SHIFT_CANCELLED, 'The business cancelled this shift');
    }

    const yes = dto.answer === 'YES';
    const type = TYPE_FOR_PROMPT[dto.prompt];
    const existing = await this.prisma.confirmation.findUnique({
      where: { bookingId_type: { bookingId, type } },
    });

    if (yes && (PAST_CONFIRMATION.includes(booking.status) || this.confirmed(existing?.response))) {
      throw new AppException(ErrorCode.ALREADY_CONFIRMED, 'This shift is already confirmed');
    }

    if (!ANSWERABLE.includes(booking.status)) {
      throw new AppException(
        ErrorCode.ILLEGAL_TRANSITION,
        `A ${booking.status} booking cannot be confirmed or declined`,
      );
    }

    // A "no" is information for ops, not a cancellation: the booking stays as it is.
    if (yes) {
      await this.bookings.transition({
        bookingId,
        to: BookingStatus.CONFIRMED,
        actorType: ActorType.WORKER,
        actorId: workerId,
        metadata: { prompt: dto.prompt },
      });
    }

    const now = new Date();
    const response = yes ? ConfirmationResponse.CONFIRMED : ConfirmationResponse.DECLINED;
    await this.prisma.confirmation.upsert({
      where: { bookingId_type: { bookingId, type } },
      create: { bookingId, type, scheduledAt: now, response, respondedAt: now },
      update: { response, respondedAt: now },
    });

    return this.shifts.bookingFor(workerId, bookingId);
  }

  private confirmed(response?: ConfirmationResponse): boolean {
    return response === ConfirmationResponse.CONFIRMED;
  }
}
