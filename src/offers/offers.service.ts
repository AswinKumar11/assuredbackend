import { Injectable } from '@nestjs/common';
import { ActorType, BookingStatus, RequirementStatus, WorkerStatus } from '@prisma/client';

import { BookingsService } from '../bookings/bookings.service';
import { ConfigKey } from '../config/config-keys';
import { PlatformConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../shared/errors/app.exception';
import { ErrorCode } from '../shared/errors/error-codes';
import { BookingDto } from '../shifts/dto/shifts.dto';
import { ShiftsService } from '../shifts/shifts.service';

/** The offer id on the wire is the id of the OFFERED booking row. */
const ALREADY_ACCEPTED: BookingStatus[] = [
  BookingStatus.ACCEPTED,
  BookingStatus.CONFIRMED,
  BookingStatus.CHECKED_IN,
  BookingStatus.CHECKED_OUT,
  BookingStatus.COMPLETED,
];

@Injectable()
export class OffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly shifts: ShiftsService,
    private readonly config: PlatformConfigService,
  ) {}

  async accept(workerId: string, offerId: string): Promise<BookingDto> {
    const offer = await this.load(workerId, offerId);

    if (offer.worker.status !== WorkerStatus.VETTED) {
      throw new AppException(ErrorCode.NOT_VETTED, 'Worker is not verified yet');
    }

    // A retry of an accept that already landed is success, not an error.
    if (ALREADY_ACCEPTED.includes(offer.status)) {
      return this.shifts.bookingFor(workerId, offerId);
    }

    this.assertOpen(offer);

    if (offer.requirement.status === RequirementStatus.FILLED) {
      throw new AppException(ErrorCode.SEAT_FILLED, 'This seat has already been filled');
    }

    await this.bookings.assertNoOverlap(
      workerId,
      offer.requirement.startsAt,
      offer.requirement.endsAt,
    );

    // The partial unique index on the seat decides concurrent accepts; the
    // loser surfaces as SEAT_FILLED from the transition.
    await this.bookings.transition({
      bookingId: offerId,
      to: BookingStatus.ACCEPTED,
      actorType: ActorType.WORKER,
      actorId: workerId,
      expectedFrom: [BookingStatus.OFFERED],
    });

    return this.shifts.bookingFor(workerId, offerId);
  }

  async decline(workerId: string, offerId: string, reasonCode?: string): Promise<void> {
    const offer = await this.load(workerId, offerId);

    if (offer.status === BookingStatus.DECLINED) return;
    this.assertOpen(offer);

    if (reasonCode) await this.assertKnownReason(reasonCode);

    await this.bookings.transition({
      bookingId: offerId,
      to: BookingStatus.DECLINED,
      actorType: ActorType.WORKER,
      actorId: workerId,
      reason: reasonCode,
      expectedFrom: [BookingStatus.OFFERED],
      data: { declineReasonCode: reasonCode ?? null },
    });
  }

  /** Someone else's offer is indistinguishable from one that does not exist. */
  private async load(workerId: string, offerId: string) {
    const offer = await this.prisma.booking.findFirst({
      where: { id: offerId, workerId },
      include: { requirement: true, worker: { select: { status: true } } },
    });
    if (!offer) throw new AppException(ErrorCode.NOT_FOUND, 'Offer not found');
    return offer;
  }

  private assertOpen(offer: {
    status: BookingStatus;
    offerExpiresAt: Date | null;
    requirement: { status: RequirementStatus };
  }): void {
    if (offer.status === BookingStatus.EXPIRED) {
      throw new AppException(ErrorCode.OFFER_EXPIRED, 'The reply time has passed');
    }

    if (offer.status !== BookingStatus.OFFERED) {
      throw new AppException(
        offer.status === BookingStatus.DECLINED
          ? ErrorCode.ILLEGAL_TRANSITION
          : ErrorCode.OFFER_WITHDRAWN,
        'This offer is no longer available',
      );
    }

    const gone: RequirementStatus[] = [
      RequirementStatus.CANCELLED,
      RequirementStatus.COMPLETED,
      RequirementStatus.DRAFT,
    ];
    if (gone.includes(offer.requirement.status)) {
      throw new AppException(ErrorCode.OFFER_WITHDRAWN, 'This offer was withdrawn');
    }

    if (!offer.offerExpiresAt || offer.offerExpiresAt.getTime() <= Date.now()) {
      throw new AppException(ErrorCode.OFFER_EXPIRED, 'The reply time has passed');
    }
  }

  /** The list is ops-owned. While it is empty any well-formed code is accepted. */
  private async assertKnownReason(reasonCode: string): Promise<void> {
    const known = await this.config.get<Record<string, unknown>>(ConfigKey.DECLINE_REASONS);
    if (Object.keys(known).length > 0 && !(reasonCode in known)) {
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'reasonCode is not a known reason');
    }
  }
}
