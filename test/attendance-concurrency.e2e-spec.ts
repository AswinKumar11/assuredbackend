import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AttendanceKind, AttendanceVerdict, BookingStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { AttendanceService } from '../src/attendance/attendance.service';
import { AppException } from '../src/shared/errors/app.exception';
import { CONFIG_DEFAULTS } from '../src/config/config-keys';
import { PrismaService } from '../src/prisma/prisma.service';

describe('Attendance concurrency (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let attendance: AttendanceService;

  const run = randomUUID().slice(0, 8);
  const lat = 8.1781;
  const lng = 77.4345;
  const createdBookingIds: string[] = [];
  let workerId: string;
  let companyId: string;
  let requirementId: string;
  let seat = 0;

  const newBooking = async (status: BookingStatus): Promise<string> => {
    const booking = await prisma.booking.create({
      data: { requirementId, workerId, seatIndex: seat++, status },
    });
    createdBookingIds.push(booking.id);
    return booking.id;
  };

  const submission = (
    bookingId: string,
    kind: AttendanceKind,
    at: { lat: number; lng: number } = { lat, lng },
  ) => ({ bookingId, workerId, kind, lat: at.lat, lng: at.lng, accuracyM: 10 });

  const farAway = { lat: lat + 0.05, lng };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    attendance = app.get(AttendanceService);

    await prisma.config.createMany({
      data: Object.entries(CONFIG_DEFAULTS).map(([key, value]) => ({
        key,
        value: value as never,
      })),
      skipDuplicates: true,
    });

    const worker = await prisma.worker.create({ data: { phone: `+91e2e${run}` } });
    workerId = worker.id;
    const company = await prisma.company.create({
      data: { name: `E2E ${run}`, lat, lng },
    });
    companyId = company.id;
    const now = Date.now();
    const requirement = await prisma.requirement.create({
      data: {
        companyId,
        role: 'KITCHEN_HELPER',
        startsAt: new Date(now + 10 * 60_000),
        endsAt: new Date(now + 8 * 3_600_000),
        headcount: 50,
        payPaise: 65000,
        status: 'OPEN',
      },
    });
    requirementId = requirement.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } });
      if (requirementId) await prisma.requirement.deleteMany({ where: { id: requirementId } });
      if (companyId) await prisma.company.deleteMany({ where: { id: companyId } });
      if (workerId) await prisma.worker.deleteMany({ where: { id: workerId } });
    }
    await app?.close();
  });

  const liveRows = (bookingId: string, kind: AttendanceKind) =>
    prisma.attendance.findMany({
      where: { bookingId, kind, verdict: { not: AttendanceVerdict.REJECTED } },
    });

  it('collapses simultaneous identical check-ins onto one live row', async () => {
    const bookingId = await newBooking(BookingStatus.CONFIRMED);

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN)),
      ),
    );

    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    const ids = new Set(results.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id));
    expect(ids.size).toBe(1);

    expect(await liveRows(bookingId, AttendanceKind.CHECK_IN)).toHaveLength(1);

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.status).toBe(BookingStatus.CHECKED_IN);

    const transitions = await prisma.bookingEvent.count({
      where: { bookingId, toStatus: BookingStatus.CHECKED_IN },
    });
    expect(transitions).toBe(1);
  });

  it('keeps every rejected attempt submitted at the same time', async () => {
    const bookingId = await newBooking(BookingStatus.CONFIRMED);

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN, farAway)),
      ),
    );

    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    for (const r of results as PromiseRejectedResult[]) {
      expect(r.reason).toBeInstanceOf(AppException);
    }

    const rows = await prisma.attendance.findMany({ where: { bookingId } });
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.verdict === AttendanceVerdict.REJECTED)).toBe(true);

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.status).toBe(BookingStatus.CONFIRMED);
  });

  it('accepts a valid check-in after an earlier one was rejected', async () => {
    const bookingId = await newBooking(BookingStatus.CONFIRMED);

    await expect(
      attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN, farAway)),
    ).rejects.toBeInstanceOf(AppException);

    const accepted = await attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN));
    expect(accepted.verdict).not.toBe(AttendanceVerdict.REJECTED);

    const rows = await prisma.attendance.findMany({ where: { bookingId } });
    expect(rows).toHaveLength(2);
    expect(await liveRows(bookingId, AttendanceKind.CHECK_IN)).toHaveLength(1);
  });

  it('lets a valid check-in win a race against rejected ones', async () => {
    const bookingId = await newBooking(BookingStatus.CONFIRMED);

    const results = await Promise.allSettled([
      ...Array.from({ length: 4 }, () =>
        attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN, farAway)),
      ),
      ...Array.from({ length: 4 }, () =>
        attendance.submit(submission(bookingId, AttendanceKind.CHECK_IN)),
      ),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(await liveRows(bookingId, AttendanceKind.CHECK_IN)).toHaveLength(1);
    const rejected = await prisma.attendance.count({
      where: { bookingId, verdict: AttendanceVerdict.REJECTED },
    });
    expect(rejected).toBe(4);
  });

  it('enforces one live row per booking and kind in the database itself', async () => {
    const bookingId = await newBooking(BookingStatus.CONFIRMED);
    const insert = (kind: AttendanceKind, verdict: AttendanceVerdict) =>
      prisma.attendance.create({ data: { bookingId, kind, verdict } });

    await insert(AttendanceKind.CHECK_IN, AttendanceVerdict.PENDING_REVIEW);

    await expect(insert(AttendanceKind.CHECK_IN, AttendanceVerdict.ACCEPTED)).rejects.toMatchObject(
      { code: 'P2002' },
    );

    await insert(AttendanceKind.CHECK_IN, AttendanceVerdict.REJECTED);
    await insert(AttendanceKind.CHECK_IN, AttendanceVerdict.REJECTED);
    await insert(AttendanceKind.CHECK_OUT, AttendanceVerdict.ACCEPTED);

    expect(await prisma.attendance.count({ where: { bookingId } })).toBe(4);
  });
});
