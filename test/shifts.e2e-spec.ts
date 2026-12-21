import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BookingStatus } from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { TokenService } from '../src/auth/token.service';
import { CONFIG_DEFAULTS } from '../src/config/config-keys';
import { PrismaService } from '../src/prisma/prisma.service';
import { ShiftsResponse } from '../src/shifts/dto/shifts.dto';

describe('GET /v1/shifts (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  const run = randomUUID().slice(0, 8);
  const phone = `+9197${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  const otherPhone = `+9196${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  const roleCode = `E2E_ROLE_${run}`;
  const server = () => app.getHttpServer();

  let token: string;
  let workerId: string;
  let otherWorkerId: string;
  let otherToken: string;
  let companyId: string;
  const requirementIds: string[] = [];
  let offerId: string;
  let bookingId: string;
  let seat = 0;

  const login = async (p: string): Promise<{ token: string; id: string }> => {
    const worker = await prisma.worker.create({ data: { phone: p } });
    const pair = await app.get(TokenService).issueSession(worker.id, `device-${randomUUID()}`);
    return { token: pair.accessToken, id: worker.id };
  };

  const requirement = async (startsInMin: number, lengthH: number, extra = {}) => {
    const now = Date.now();
    const r = await prisma.requirement.create({
      data: {
        companyId,
        role: roleCode,
        startsAt: new Date(now + startsInMin * 60_000),
        endsAt: new Date(now + startsInMin * 60_000 + lengthH * 3_600_000),
        headcount: 10,
        payPaise: 75000,
        status: 'OPEN',
        ...extra,
      },
    });
    requirementIds.push(r.id);
    return r;
  };

  const booking = (requirementId: string, forWorker: string, status: BookingStatus, extra = {}) =>
    prisma.booking.create({
      data: { requirementId, workerId: forWorker, seatIndex: seat++, status, ...extra },
    });

  const getShifts = (t = token) =>
    request(server()).get('/v1/shifts').set('Authorization', `Bearer ${t}`);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);

    await prisma.config.createMany({
      data: Object.entries(CONFIG_DEFAULTS).map(([key, value]) => ({ key, value: value as never })),
      skipDuplicates: true,
    });

    ({ token, id: workerId } = await login(phone));
    ({ token: otherToken, id: otherWorkerId } = await login(otherPhone));
    await prisma.worker.update({
      where: { id: workerId },
      data: { languagePref: 'en', homeLat: 8.1, homeLng: 77.4 },
    });

    await prisma.role.create({
      data: { code: roleCode, labelEn: 'Kitchen helper', labelTa: 'சமையலறை உதவியாளர்' },
    });
    const company = await prisma.company.create({
      data: {
        name: `Hotel Secret ${run}`,
        addressLine: `1 Hidden Street ${run}`,
        lat: 8.1781,
        lng: 77.4345,
        areaLabel: 'Kottar',
        areaLabelTa: 'கோட்டாறு',
        verifiedVenue: true,
      },
    });
    companyId = company.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.booking.deleteMany({ where: { requirementId: { in: requirementIds } } });
      await prisma.requirement.deleteMany({ where: { id: { in: requirementIds } } });
      await prisma.company.deleteMany({ where: { id: companyId } });
      await prisma.role.deleteMany({ where: { code: roleCode } });
      await prisma.worker.deleteMany({ where: { phone: { in: [phone, otherPhone] } } });
    }
    await app?.close();
  });

  it('requires a worker session', async () => {
    await request(server()).get('/v1/shifts').expect(401);
  });

  it('returns empty lists and the server time for a worker with nothing', async () => {
    const res = await getShifts().expect(200);
    const body = res.body as ShiftsResponse;
    expect(body.offers).toEqual([]);
    expect(body.bookings).toEqual([]);
    expect(body.serverTime).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+05:30$/);
  });

  describe('with data', () => {
    beforeAll(async () => {
      // An offer for tomorrow, with a rival who already holds a seat on it.
      const offerReq = await requirement(24 * 60, 8, {
        womenFlag: 'WOMEN_PREFERRED',
        requirements: ['Black trousers'],
        requirementsTa: ['கருப்பு கால்சட்டை'],
        transportTerms: 'Cab home after 10 pm',
      });
      const offer = await booking(offerReq.id, workerId, BookingStatus.OFFERED, {
        offerExpiresAt: new Date(Date.now() + 3_600_000),
      });
      offerId = offer.id;
      await booking(offerReq.id, otherWorkerId, BookingStatus.ACCEPTED);

      // Things that must NOT appear as offers.
      const expiredReq = await requirement(48 * 60, 4);
      await booking(expiredReq.id, workerId, BookingStatus.OFFERED, {
        offerExpiresAt: new Date(Date.now() - 60_000),
      });
      const otherReq = await requirement(30 * 60, 4);
      await booking(otherReq.id, otherWorkerId, BookingStatus.OFFERED, {
        offerExpiresAt: new Date(Date.now() + 3_600_000),
      });

      // A booking opening check-in in 15 minutes, and a past, completed one.
      const soonReq = await requirement(15, 8);
      const soon = await booking(soonReq.id, workerId, BookingStatus.CONFIRMED);
      bookingId = soon.id;
      const pastReq = await requirement(-3 * 24 * 60, 8);
      await booking(pastReq.id, workerId, BookingStatus.COMPLETED);
    });

    it('lists only this worker’s live offers, with area but never venue details', async () => {
      const { offers } = (await getShifts().expect(200)).body as ShiftsResponse;

      expect(offers).toHaveLength(1);
      const [offer] = offers;
      expect(offer).toMatchObject({
        id: offerId,
        roleCode,
        roleLabel: 'Kitchen helper',
        areaLabel: 'Kottar',
        payPaise: 75000,
        headcountBooked: 1,
        shiftLength: 'FULL_DAY',
        verifiedVenue: true,
        womenFlag: 'WOMEN_PREFERRED',
        requirements: ['Black trousers'],
        transportTerms: 'Cab home after 10 pm',
      });
      expect(offer.startsAt).toMatch(/\+05:30$/);
      expect(offer.replyBy).toMatch(/\+05:30$/);

      const raw = JSON.stringify(offers);
      for (const leaked of [`Hotel Secret ${run}`, 'Hidden Street', 'venueName', 'venueLat']) {
        expect(raw).not.toContain(leaked);
      }
    });

    it('lists upcoming bookings with venue details and drops past ones', async () => {
      const { bookings } = (await getShifts().expect(200)).body as ShiftsResponse;

      expect(bookings).toHaveLength(1);
      expect(bookings[0]).toMatchObject({
        id: bookingId,
        venueName: `Hotel Secret ${run}`,
        venueLat: 8.1781,
        venueLng: 77.4345,
        areaLabel: 'Kottar',
        phase: 'CHECK_IN_OPEN',
        confirmation: 'CONFIRMED',
        checkedInAt: null,
        checkedOutAt: null,
      });
      expect(bookings[0].distanceKm).toBeGreaterThan(0);
    });

    it('answers in Tamil for a worker whose language is Tamil', async () => {
      await prisma.worker.update({ where: { id: workerId }, data: { languagePref: 'ta' } });
      const { offers, bookings } = (await getShifts().expect(200)).body as ShiftsResponse;

      expect(offers[0]).toMatchObject({
        roleLabel: 'சமையலறை உதவியாளர்',
        areaLabel: 'கோட்டாறு',
        requirements: ['கருப்பு கால்சட்டை'],
        transportTerms: 'Cab home after 10 pm',
      });
      expect(bookings[0].roleLabel).toBe('சமையலறை உதவியாளர்');
    });

    it('never shows one worker another worker’s shifts', async () => {
      const { offers, bookings } = (await getShifts(otherToken).expect(200)).body as ShiftsResponse;
      expect(offers.map((o) => o.id)).not.toContain(offerId);
      expect(bookings.map((b) => b.id)).not.toContain(bookingId);
    });
  });
});
