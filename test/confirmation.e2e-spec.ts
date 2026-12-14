import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BookingStatus, RequirementStatus } from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { BookingDto } from '../src/shifts/dto/shifts.dto';

describe('POST /v1/bookings/:id/confirmation (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  const run = randomUUID().slice(0, 8);
  const server = () => app.getHttpServer();
  const HOUR = 3_600_000;

  interface Actor {
    id: string;
    token: string;
  }
  let me: Actor;
  let other: Actor;
  let companyId: string;
  const requirementIds: string[] = [];
  const keys: string[] = [];
  let seat = 0;

  const actor = async (): Promise<Actor> => {
    const worker = await prisma.worker.create({
      data: { phone: `+9191${Math.floor(10_000_000 + Math.random() * 89_999_999)}` },
    });
    const pair = await app.get(TokenService).issueSession(worker.id, `device-${randomUUID()}`);
    return { id: worker.id, token: pair.accessToken };
  };

  const booking = async (
    status: BookingStatus = BookingStatus.ACCEPTED,
    reqStatus: RequirementStatus = 'OPEN',
    owner = me,
  ) => {
    const startsAt = new Date(Date.now() + 20 * HOUR);
    const req = await prisma.requirement.create({
      data: {
        companyId,
        role: 'E2E_ROLE',
        startsAt,
        endsAt: new Date(startsAt.getTime() + 8 * HOUR),
        headcount: 5,
        payPaise: 65000,
        status: reqStatus,
      },
    });
    requirementIds.push(req.id);
    return prisma.booking.create({
      data: { requirementId: req.id, workerId: owner.id, seatIndex: seat++, status },
    });
  };

  const answer = (
    id: string,
    prompt: string,
    ans: string,
    who = me,
    key: string = randomUUID(),
  ) => {
    keys.push(key);
    return request(server())
      .post(`/v1/bookings/${id}/confirmation`)
      .set('Authorization', `Bearer ${who.token}`)
      .set('Idempotency-Key', key)
      .send({ prompt, answer: ans });
  };

  const status = async (id: string) =>
    (await prisma.booking.findUniqueOrThrow({ where: { id } })).status;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);

    me = await actor();
    other = await actor();
    companyId = (
      await prisma.company.create({ data: { name: `E2E ${run}`, lat: 8.1781, lng: 77.4345 } })
    ).id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.idempotencyRecord.deleteMany({ where: { key: { in: keys } } });
      await prisma.booking.deleteMany({ where: { requirementId: { in: requirementIds } } });
      await prisma.requirement.deleteMany({ where: { id: { in: requirementIds } } });
      await prisma.company.deleteMany({ where: { id: companyId } });
      await prisma.worker.deleteMany({ where: { id: { in: [me.id, other.id] } } });
    }
    await app?.close();
  });

  it('needs a session, an Idempotency-Key and a valid body', async () => {
    const b = await booking();
    const path = `/v1/bookings/${b.id}/confirmation`;
    await request(server()).post(path).send({ prompt: 'EVENING', answer: 'YES' }).expect(401);
    await request(server())
      .post(path)
      .set('Authorization', `Bearer ${me.token}`)
      .send({ prompt: 'EVENING', answer: 'YES' })
      .expect(400);
    await answer(b.id, 'NOON', 'YES').expect(400);
    await answer(b.id, 'EVENING', 'MAYBE').expect(400);
    expect(await status(b.id)).toBe(BookingStatus.ACCEPTED);
  });

  it('confirms the booking on a yes', async () => {
    const b = await booking();
    const res = await answer(b.id, 'EVENING', 'YES').expect(200);

    expect((res.body as BookingDto).confirmation).toBe('CONFIRMED');
    expect(await status(b.id)).toBe(BookingStatus.CONFIRMED);

    const row = await prisma.confirmation.findUniqueOrThrow({
      where: { bookingId_type: { bookingId: b.id, type: 'DAY_BEFORE' } },
    });
    expect(row).toMatchObject({ response: 'CONFIRMED' });
    expect(row.respondedAt).not.toBeNull();

    const events = await prisma.bookingEvent.findMany({ where: { bookingId: b.id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ fromStatus: 'ACCEPTED', toStatus: 'CONFIRMED' });
  });

  it('answers ALREADY_CONFIRMED to a repeated yes', async () => {
    const b = await booking();
    await answer(b.id, 'EVENING', 'YES').expect(200);
    const again = await answer(b.id, 'EVENING', 'YES').expect(409);
    expect(again.body).toMatchObject({ code: 'ALREADY_CONFIRMED' });
    expect(await prisma.bookingEvent.count({ where: { bookingId: b.id } })).toBe(1);
  });

  it('records a no without cancelling anything', async () => {
    const b = await booking();
    const res = await answer(b.id, 'EVENING', 'NO').expect(200);

    expect((res.body as BookingDto).confirmation).toBe('DECLINED');
    expect(await status(b.id)).toBe(BookingStatus.ACCEPTED);
    expect(await prisma.bookingEvent.count({ where: { bookingId: b.id } })).toBe(0);
    const row = await prisma.confirmation.findFirstOrThrow({ where: { bookingId: b.id } });
    expect(row.response).toBe('DECLINED');
  });

  it('lets the worker change their mind, and the latest answer wins', async () => {
    const b = await booking();
    await answer(b.id, 'EVENING', 'NO').expect(200);
    const afterYes = await answer(b.id, 'EVENING', 'YES').expect(200);
    expect((afterYes.body as BookingDto).confirmation).toBe('CONFIRMED');
    expect(await prisma.confirmation.count({ where: { bookingId: b.id } })).toBe(1);

    const c = await booking();
    await answer(c.id, 'EVENING', 'NO').expect(200);
    const morning = await answer(c.id, 'MORNING', 'YES').expect(200);
    expect((morning.body as BookingDto).confirmation).toBe('CONFIRMED');

    const d = await booking();
    await answer(d.id, 'EVENING', 'YES').expect(200);
    const late = await answer(d.id, 'MORNING', 'NO').expect(200);
    expect((late.body as BookingDto).confirmation).toBe('DECLINED');
    expect(await status(d.id)).toBe(BookingStatus.CONFIRMED);
  });

  it('updates the row the dispatch job scheduled instead of adding another', async () => {
    const b = await booking();
    const scheduledAt = new Date(Date.now() - HOUR);
    await prisma.confirmation.create({
      data: {
        bookingId: b.id,
        type: 'DAY_BEFORE',
        scheduledAt,
        channel: 'PUSH',
        sentAt: scheduledAt,
      },
    });

    await answer(b.id, 'EVENING', 'YES').expect(200);

    const rows = await prisma.confirmation.findMany({ where: { bookingId: b.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ response: 'CONFIRMED', channel: 'PUSH' });
    expect(rows[0].scheduledAt.getTime()).toBe(scheduledAt.getTime());
  });

  it('answers SHIFT_CANCELLED when the business cancelled', async () => {
    const byOps = await booking(BookingStatus.CANCELLED_BY_OPS);
    expect((await answer(byOps.id, 'EVENING', 'YES').expect(409)).body).toMatchObject({
      code: 'SHIFT_CANCELLED',
    });

    const reqCancelled = await booking(BookingStatus.ACCEPTED, 'CANCELLED');
    expect((await answer(reqCancelled.id, 'MORNING', 'NO').expect(409)).body).toMatchObject({
      code: 'SHIFT_CANCELLED',
    });
  });

  it('refuses a booking that is not accepted yet, and treats a late yes as already confirmed', async () => {
    const offered = await booking(BookingStatus.OFFERED);
    expect((await answer(offered.id, 'EVENING', 'YES').expect(409)).body).toMatchObject({
      code: 'ILLEGAL_TRANSITION',
    });

    const checkedIn = await booking(BookingStatus.CHECKED_IN);
    expect((await answer(checkedIn.id, 'MORNING', 'YES').expect(409)).body).toMatchObject({
      code: 'ALREADY_CONFIRMED',
    });
    expect((await answer(checkedIn.id, 'MORNING', 'NO').expect(409)).body).toMatchObject({
      code: 'ILLEGAL_TRANSITION',
    });
  });

  it('treats another worker’s booking as not found', async () => {
    const theirs = await booking(BookingStatus.ACCEPTED, 'OPEN', other);
    await answer(theirs.id, 'EVENING', 'YES').expect(404);
    expect(await status(theirs.id)).toBe(BookingStatus.ACCEPTED);
  });

  it('confirms once when the same yes arrives twice at the same moment', async () => {
    const b = await booking();
    const results = await Promise.all([
      answer(b.id, 'EVENING', 'YES'),
      answer(b.id, 'EVENING', 'YES'),
    ]);
    expect(results.map((r) => r.status).sort()).toContain(200);
    expect(await status(b.id)).toBe(BookingStatus.CONFIRMED);
    expect(await prisma.bookingEvent.count({ where: { bookingId: b.id } })).toBe(1);
    expect(await prisma.confirmation.count({ where: { bookingId: b.id } })).toBe(1);
  });
});
