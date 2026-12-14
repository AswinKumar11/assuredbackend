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
import { HistoryResponse } from '../src/workers/dto/history.dto';

describe('GET /v1/workers/me/history (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  const run = randomUUID().slice(0, 8);
  const roleCode = `E2E_ROLE_${run}`;
  const server = () => app.getHttpServer();
  const DAY = 24 * 3_600_000;

  let token: string;
  let workerId: string;
  let otherWorkerId: string;
  let companyId: string;
  const requirementIds: string[] = [];
  const ids: Record<string, string> = {};
  let seat = 0;

  const session = async (phone: string) => {
    const worker = await prisma.worker.create({ data: { phone } });
    const pair = await app.get(TokenService).issueSession(worker.id, `device-${randomUUID()}`);
    return { id: worker.id, token: pair.accessToken };
  };

  const shift = async (
    name: string,
    daysAgo: number,
    status: BookingStatus,
    forWorker = workerId,
  ) => {
    const startsAt = new Date(Date.now() - daysAgo * DAY);
    const req = await prisma.requirement.create({
      data: {
        companyId,
        role: roleCode,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 8 * 3_600_000),
        headcount: 10,
        payPaise: 65000,
        status: 'COMPLETED',
      },
    });
    requirementIds.push(req.id);
    const booking = await prisma.booking.create({
      data: { requirementId: req.id, workerId: forWorker, seatIndex: seat++, status },
    });
    ids[name] = booking.id;
    return booking;
  };

  const get = (query = '', t = token) =>
    request(server()).get(`/v1/workers/me/history${query}`).set('Authorization', `Bearer ${t}`);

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

    const a = await session(`+9195${Math.floor(10_000_000 + Math.random() * 89_999_999)}`);
    const b = await session(`+9194${Math.floor(10_000_000 + Math.random() * 89_999_999)}`);
    ({ token, id: workerId } = a);
    otherWorkerId = b.id;

    await prisma.role.create({
      data: { code: roleCode, labelEn: 'Kitchen helper', labelTa: 'சமையலறை உதவியாளர்' },
    });
    companyId = (
      await prisma.company.create({
        data: { name: `Hotel Saravana ${run}`, lat: 8.1781, lng: 77.4345 },
      })
    ).id;

    await shift('completed1', 2, BookingStatus.COMPLETED);
    await shift('noShow', 3, BookingStatus.NO_SHOW);
    const disputed = await shift('disputed', 4, BookingStatus.COMPLETED);
    await prisma.dispute.create({
      data: { workerId, bookingId: disputed.id, target: 'PAY', reason: 'Short paid' },
    });
    await shift('settling', 5, BookingStatus.CHECKED_OUT);
    await shift('completed2', 6, BookingStatus.COMPLETED);
    await shift('completed3', 7, BookingStatus.COMPLETED);

    // Must never appear.
    await shift('upcoming', -2, BookingStatus.ACCEPTED);
    await shift('cancelled', 8, BookingStatus.CANCELLED_BY_OPS);
    await shift('someoneElses', 2, BookingStatus.COMPLETED, otherWorkerId);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.dispute.deleteMany({ where: { workerId } });
      await prisma.booking.deleteMany({ where: { requirementId: { in: requirementIds } } });
      await prisma.requirement.deleteMany({ where: { id: { in: requirementIds } } });
      await prisma.company.deleteMany({ where: { id: companyId } });
      await prisma.role.deleteMany({ where: { code: roleCode } });
      await prisma.worker.deleteMany({ where: { id: { in: [workerId, otherWorkerId] } } });
    }
    await app?.close();
  });

  it('requires a worker session', async () => {
    await request(server()).get('/v1/workers/me/history').expect(401);
  });

  it('lists past shifts newest first with the right outcome and pay', async () => {
    const body = (await get().expect(200)).body as HistoryResponse;

    expect(body.nextCursor).toBeNull();
    expect(body.items.map((i) => i.id)).toEqual([
      ids.completed1,
      ids.noShow,
      ids.disputed,
      ids.settling,
      ids.completed2,
      ids.completed3,
    ]);

    const by = (name: string) => body.items.find((i) => i.id === ids[name])!;
    expect(by('completed1')).toMatchObject({
      roleLabel: 'Kitchen helper',
      venueName: `Hotel Saravana ${run}`,
      outcome: 'COMPLETED',
      payPaise: 65000,
      noShowReason: null,
    });
    expect(by('noShow')).toMatchObject({
      outcome: 'NO_SHOW',
      payPaise: null,
      noShowReason: 'No check-in recorded',
    });
    expect(by('disputed')).toMatchObject({ outcome: 'DISPUTED', payPaise: null });
    expect(by('settling')).toMatchObject({ outcome: 'COMPLETED', payPaise: null });
    expect(by('completed1').startsAt).toMatch(/\+05:30$/);
  });

  it('pages through the list without repeats or gaps', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;

    do {
      const query: string = `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const body = (await get(query).expect(200)).body as HistoryResponse;
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toEqual([
      ids.completed1,
      ids.noShow,
      ids.disputed,
      ids.settling,
      ids.completed2,
      ids.completed3,
    ]);
  });

  it('answers in Tamil for a Tamil-language worker', async () => {
    await prisma.worker.update({ where: { id: workerId }, data: { languagePref: 'ta' } });
    const body = (await get().expect(200)).body as HistoryResponse;
    const noShow = body.items.find((i) => i.id === ids.noShow)!;
    expect(noShow.roleLabel).toBe('சமையலறை உதவியாளர்');
    expect(noShow.noShowReason).toBe('வருகை பதிவு செய்யப்படவில்லை');
  });

  it('never returns another worker’s shifts', async () => {
    const body = (await get().expect(200)).body as HistoryResponse;
    expect(body.items.map((i) => i.id)).not.toContain(ids.someoneElses);
  });

  it('refuses a malformed cursor and an out-of-range limit', async () => {
    const bad = await get('?cursor=not-a-cursor').expect(400);
    expect(bad.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    await get('?limit=0').expect(400);
    await get('?limit=51').expect(400);
    await get('?limit=abc').expect(400);
  });
});
