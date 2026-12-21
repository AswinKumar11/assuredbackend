import { Injectable } from '@nestjs/common';
import {
  AttendanceVerdict,
  Booking,
  BookingStatus,
  Company,
  ConfirmationType,
  Prisma,
  Requirement,
  Worker,
} from '@prisma/client';

import { PlatformConfigService } from '../config/config.service';
import { ConfigKey } from '../config/config-keys';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../shared/errors/app.exception';
import { ErrorCode } from '../shared/errors/error-codes';
import { GeoService } from '../shared/geo/geo.service';
import { BookingDto, OfferDto, ShiftsResponse } from './dto/shifts.dto';
import { formatIst, startOfIstDay } from './ist';
import { deriveConfirmation, derivePhase, pickList, pickText, shiftLength } from './shift-mapping';

const OCCUPYING: BookingStatus[] = [
  BookingStatus.ACCEPTED,
  BookingStatus.CONFIRMED,
  BookingStatus.CHECKED_IN,
  BookingStatus.CHECKED_OUT,
  BookingStatus.COMPLETED,
];

const bookingInclude = {
  requirement: { include: { company: true } },
  confirmations: true,
  attendance: { where: { verdict: { not: AttendanceVerdict.REJECTED } } },
} satisfies Prisma.BookingInclude;

type BookingRow = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;
type RequirementWithCompany = Requirement & { company: Company };

@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: PlatformConfigService,
    private readonly geo: GeoService,
  ) {}

  async list(workerId: string): Promise<ShiftsResponse> {
    const now = new Date();

    const worker = await this.prisma.worker.findUnique({ where: { id: workerId } });
    if (!worker) throw new AppException(ErrorCode.NOT_FOUND, 'Worker not found');

    const [offerRows, bookingRows, opensBefore, closesAfter] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          workerId,
          status: BookingStatus.OFFERED,
          offerExpiresAt: { gt: now },
          requirement: { status: 'OPEN', startsAt: { gt: now } },
        },
        include: { requirement: { include: { company: true } } },
        orderBy: { offerExpiresAt: 'asc' },
      }),
      this.prisma.booking.findMany({
        where: {
          workerId,
          status: { in: OCCUPYING },
          requirement: { endsAt: { gte: startOfIstDay(now) } },
        },
        include: bookingInclude,
        orderBy: { requirement: { startsAt: 'asc' } },
      }),
      this.config.getNumber(ConfigKey.CHECK_IN_WINDOW_BEFORE_MIN),
      this.config.getNumber(ConfigKey.CHECK_IN_WINDOW_AFTER_MIN),
    ]);

    const language = worker.languagePref;
    const requirementIds = [...new Set(offerRows.map((o) => o.requirementId))];
    const roleCodes = [...new Set([...offerRows, ...bookingRows].map((b) => b.requirement.role))];

    const [roles, headcounts] = await Promise.all([
      this.prisma.role.findMany({ where: { code: { in: roleCodes } } }),
      this.prisma.booking.groupBy({
        by: ['requirementId'],
        where: {
          requirementId: { in: requirementIds },
          status: { in: OCCUPYING },
          workerId: { not: workerId },
        },
        _count: { _all: true },
      }),
    ]);

    const roleLabel = (code: string): string => {
      const role = roles.find((r) => r.code === code);
      return role ? (language === 'ta' ? role.labelTa : role.labelEn) : code;
    };
    const others = new Map(headcounts.map((h) => [h.requirementId, h._count._all]));

    return {
      serverTime: formatIst(now),
      offers: offerRows.map((row) =>
        this.toOffer(row, row.requirement, language, roleLabel, others.get(row.requirementId) ?? 0),
      ),
      bookings: bookingRows.map((row) =>
        this.toBooking(row, worker, now, language, roleLabel, opensBefore, closesAfter),
      ),
    };
  }

  /** One booking in the Home shape. Used by endpoints that answer with the updated booking. */
  async bookingFor(workerId: string, bookingId: string): Promise<BookingDto> {
    const [row, worker, opensBefore, closesAfter] = await Promise.all([
      this.prisma.booking.findFirst({
        where: { id: bookingId, workerId },
        include: bookingInclude,
      }),
      this.prisma.worker.findUnique({ where: { id: workerId } }),
      this.config.getNumber(ConfigKey.CHECK_IN_WINDOW_BEFORE_MIN),
      this.config.getNumber(ConfigKey.CHECK_IN_WINDOW_AFTER_MIN),
    ]);
    if (!row || !worker) throw new AppException(ErrorCode.NOT_FOUND, 'Booking not found');

    const role = await this.prisma.role.findUnique({ where: { code: row.requirement.role } });
    const roleLabel = (code: string): string =>
      role ? (worker.languagePref === 'ta' ? role.labelTa : role.labelEn) : code;

    return this.toBooking(
      row,
      worker,
      new Date(),
      worker.languagePref,
      roleLabel,
      opensBefore,
      closesAfter,
    );
  }

  /** Area only: no venue name, address or coordinates on an offer (BR-03, OFFER-09). */
  private toOffer(
    row: Booking,
    requirement: RequirementWithCompany,
    language: string,
    roleLabel: (code: string) => string,
    headcountBooked: number,
  ): OfferDto {
    return {
      id: row.id,
      roleCode: requirement.role,
      roleLabel: roleLabel(requirement.role),
      areaLabel: this.areaLabel(requirement.company, language),
      startsAt: formatIst(requirement.startsAt),
      endsAt: formatIst(requirement.endsAt),
      payPaise: requirement.payPaise,
      replyBy: formatIst(row.offerExpiresAt as Date),
      headcountBooked,
      shiftLength: shiftLength(requirement.startsAt, requirement.endsAt),
      verifiedVenue: requirement.company.verifiedVenue,
      womenFlag: requirement.womenFlag,
      requirements: pickList(language, requirement.requirements, requirement.requirementsTa),
      transportTerms: pickText(language, requirement.transportTerms, requirement.transportTermsTa),
    };
  }

  private toBooking(
    row: BookingRow,
    worker: Worker,
    now: Date,
    language: string,
    roleLabel: (code: string) => string,
    opensBefore: number,
    closesAfter: number,
  ): BookingDto {
    const { requirement } = row;
    const { company } = requirement;

    // The worker's latest answer wins: a "no" last evening is undone by a "yes" this morning.
    const latestAnswer = row.confirmations
      .filter((c) => c.respondedAt !== null)
      .sort((x, y) => (y.respondedAt as Date).getTime() - (x.respondedAt as Date).getTime())[0];
    const confirmation = deriveConfirmation(
      row.status,
      latestAnswer ? [latestAnswer.response] : [],
    );
    const confirmFrom =
      row.confirmations.find((c) => c.type === ConfirmationType.DAY_BEFORE)?.scheduledAt ?? null;

    const checkIn = row.attendance.find((a) => a.kind === 'CHECK_IN');
    const checkOut = row.attendance.find((a) => a.kind === 'CHECK_OUT');
    const capturedAt = (a?: { derivedCaptureAt: Date | null; serverReceivedAt: Date }) =>
      a ? formatIst(a.derivedCaptureAt ?? a.serverReceivedAt) : null;

    const distanceKm =
      worker.homeLat !== null && worker.homeLng !== null
        ? Math.round(
            (this.geo.distanceMetres(
              { lat: worker.homeLat, lng: worker.homeLng },
              { lat: company.lat, lng: company.lng },
            ) /
              1000) *
              10,
          ) / 10
        : null;

    return {
      id: row.id,
      roleCode: requirement.role,
      roleLabel: roleLabel(requirement.role),
      areaLabel: this.areaLabel(company, language),
      venueName: company.name,
      venueLat: company.lat,
      venueLng: company.lng,
      distanceKm,
      startsAt: formatIst(requirement.startsAt),
      endsAt: formatIst(requirement.endsAt),
      payPaise: requirement.payPaise,
      phase: derivePhase({
        status: row.status,
        now,
        startsAt: requirement.startsAt,
        checkInOpensMinutesBefore: opensBefore,
        checkInClosesMinutesAfter: closesAfter,
        confirmation,
        confirmFrom,
      }),
      confirmation,
      confirmFrom: confirmFrom ? formatIst(confirmFrom) : null,
      checkedInAt: capturedAt(checkIn),
      checkedOutAt: capturedAt(checkOut),
    };
  }

  private areaLabel(company: Company, language: string): string {
    return (
      pickText(language, company.areaLabel, company.areaLabelTa) ??
      company.district ??
      company.state ??
      ''
    );
  }
}
