import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { BookingStatus, RequirementStatus, WorkerStatus } from '@prisma/client';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { TokenService } from '../src/auth/token.service';
import { ConfigKey } from '../src/config/config-keys';
import { PlatformConfigService } from '../src/config/config.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { BookingDto } from '../src/shifts/dto/shifts.dto';

describe('Offer accept and decline (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let platform: PlatformConfigService;

  const run = randomUUID().slice(0, 8);
  const roleCode = `E2E_ROLE_${run}`;
  const server = () => app.getHttpServer();
  const HOUR = 3_600_000;

  interface Actor {
    id: string;
    token: string;
  }
  let me: Actor;
  let rival: Actor;
  let unvetted: Actor;
  let companyId: string;
  const requirementIds: string[] = [];
  const keys: string[] = [];
  let seat = 0;

  const actor = async (status: WorkerStatus): Promise<Actor> => {
    const worker = await prisma.worker.create({
      data: { phone: `+9192${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, status },
    });
    const pair = await app.get(TokenService).issueSession(worker.id, `device-${randomUUID()}`);
    return { id: worker.id, token: pair.accessToken };
  };

  const offer = async (
    forWorker: Actor,
    opts: {
      status?: BookingStatus;
      expiresInMin?: number;
      startsInH?: number;
      reqStatus?: RequirementStatus;
      requirementId?: string;
      seatIndex?: number;
    } = {},
  ) => {
    let requirementId = opts.requirementId;
    if (!requirementId) {
      const startsAt = new Date(Date.now() + (opts.startsInH ?? 48) * HOUR);
      const req = await prisma.requirement.create({
        data: {
          companyId,
          role: roleCode,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 8 * HOUR),
          headcount: 5,
          payPaise: 65000,
          status: opts.reqStatus ?? 'OPEN',
        },
      });
      requirementIds.push(req.id);
      requirementId = req.id;
    }
    return prisma.booking.create({
      data: {
        requirementId,
        workerId: forWorker.id,
        seatIndex: opts.seatIndex ?? seat++,
        status: opts.status ?? BookingStatus.OFFERED,
        offerExpiresAt: new Date(Date.now() + (opts.expiresInMin ?? 60) * 60_000),
      },
    });
  };

  const post = (path: string, who: Actor, body?: object, key: string = randomUUID()) => {
    keys.push(key);
    const req = request(server())
      .post(path)
      .set('Authorization', `Bearer ${who.token}`)
      .set('Idempotency-Key', key);
    return body ? req.send(body) : req;
  };
  const accept = (id: string, who = me, key?: string) =>
    post(`/v1/offers/${id}/accept`, who, undefined, key);
  const decline = (id: string, body?: object, who = me) =>
    post(`/v1/offers/${id}/decline`, who, body);

  const status = async (id: string) =>
    (await prisma.booking.findUniqueOrThrow({ where: { id } })).status;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    platform = app.get(PlatformConfigService);

    me = await actor(WorkerStatus.VETTED);
    rival = await actor(WorkerStatus.VETTED);
    unvetted = await actor(WorkerStatus.PENDING_VETTING);

    await prisma.role.create({ data: { code: roleCode, labelEn: 'Kitchen helper', labelTa: 'x' } });
    companyId = (
      await prisma.company.create({
        data: { name: `Hotel Revealed ${run}`, lat: 8.1781, lng: 77.4345, areaLabel: 'Kottar' },
      })
    ).id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.config.deleteMany({ where: { key: ConfigKey.DECLINE_REASONS } });
      await app.get(PlatformConfigService)['redis'].del(`config:${ConfigKey.DECLINE_REASONS}`);
      await prisma.idempotencyRecord.deleteMany({ where: { key: { in: keys } } });
      await prisma.booking.deleteMany({ where: { requirementId: { in: requirementIds } } });
      await prisma.requirement.deleteMany({ where: { id: { in: requirementIds } } });
      await prisma.company.deleteMany({ where: { id: companyId } });
      await prisma.role.deleteMany({ where: { code: roleCode } });
      await prisma.worker.deleteMany({
        where: { id: { in: [me.id, rival.id, unvetted.id] } },
      });
      await prisma.configAudit.deleteMany({ where: { key: ConfigKey.DECLINE_REASONS } });
    }
    await app?.close();
  });

  describe('accept', () => {
    it('needs a session and an Idempotency-Key', async () => {
      const o = await offer(me);
      await request(server()).post(`/v1/offers/${o.id}/accept`).expect(401);
      await request(server())
        .post(`/v1/offers/${o.id}/accept`)
        .set('Authorization', `Bearer ${me.token}`)
        .expect(400);
      expect(await status(o.id)).toBe(BookingStatus.OFFERED);
    });

    it('books the shift and reveals the venue', async () => {
      const o = await offer(me);
      const res = await accept(o.id).expect(200);
      const booking = res.body as BookingDto;

      expect(booking).toMatchObject({
        id: o.id,
        venueName: `Hotel Revealed ${run}`,
        phase: 'UPCOMING',
        confirmation: 'PENDING',
      });
      expect(await status(o.id)).toBe(BookingStatus.ACCEPTED);

      const events = await prisma.bookingEvent.findMany({ where: { bookingId: o.id } });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        fromStatus: 'OFFERED',
        toStatus: 'ACCEPTED',
        actorType: 'WORKER',
        actorId: me.id,
      });
    });

    it('replays the same key and treats a fresh key as success, never a second booking', async () => {
      const o = await offer(me, { startsInH: 150 });
      const key = randomUUID();
      const first = await accept(o.id, me, key).expect(200);
      const replay = await accept(o.id, me, key).expect(200);
      expect(replay.headers['idempotent-replay']).toBe('true');
      expect(replay.body).toEqual(first.body);

      await accept(o.id).expect(200);
      expect(await prisma.bookingEvent.count({ where: { bookingId: o.id } })).toBe(1);
    });

    it('refuses an unverified worker', async () => {
      const o = await offer(unvetted);
      const res = await accept(o.id, unvetted).expect(403);
      expect(res.body).toMatchObject({ code: 'NOT_VETTED' });
      expect(await status(o.id)).toBe(BookingStatus.OFFERED);
    });

    it('answers OFFER_EXPIRED once the reply time has passed', async () => {
      const lapsed = await offer(me, { expiresInMin: -5 });
      expect((await accept(lapsed.id).expect(410)).body).toMatchObject({ code: 'OFFER_EXPIRED' });

      const marked = await offer(me, { status: BookingStatus.EXPIRED });
      expect((await accept(marked.id).expect(410)).body).toMatchObject({ code: 'OFFER_EXPIRED' });
    });

    it('answers OFFER_WITHDRAWN when ops pulled the offer or the requirement', async () => {
      const pulled = await offer(me, { status: BookingStatus.CANCELLED_BY_OPS });
      expect((await accept(pulled.id).expect(409)).body).toMatchObject({
        code: 'OFFER_WITHDRAWN',
      });

      const cancelled = await offer(me, { reqStatus: 'CANCELLED' });
      expect((await accept(cancelled.id).expect(409)).body).toMatchObject({
        code: 'OFFER_WITHDRAWN',
      });
    });

    it('answers SEAT_FILLED to the loser when two workers accept the same seat at once', async () => {
      const first = await offer(me, { startsInH: 72 });
      const second = await offer(rival, {
        requirementId: first.requirementId,
        seatIndex: first.seatIndex,
      });

      const results = await Promise.all([accept(first.id, me), accept(second.id, rival)]);
      const codes = results.map((r) => r.status).sort();
      expect(codes).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body).toMatchObject({ code: 'SEAT_FILLED' });

      const occupied = await prisma.booking.count({
        where: { requirementId: first.requirementId, status: BookingStatus.ACCEPTED },
      });
      expect(occupied).toBe(1);
    });

    it('answers OVERLAPPING_BOOKING for a clashing shift', async () => {
      const held = await offer(me, { startsInH: 100 });
      await accept(held.id).expect(200);
      const clash = await offer(me, { startsInH: 102 });

      expect((await accept(clash.id).expect(409)).body).toMatchObject({
        code: 'OVERLAPPING_BOOKING',
      });
      expect(await status(clash.id)).toBe(BookingStatus.OFFERED);
    });

    it('treats another worker’s offer as not found', async () => {
      const theirs = await offer(rival);
      await accept(theirs.id, me).expect(404);
      await decline(theirs.id).expect(404);
      expect(await status(theirs.id)).toBe(BookingStatus.OFFERED);
    });
  });

  describe('decline', () => {
    it('works with no reason', async () => {
      const o = await offer(me);
      await decline(o.id).expect(204);
      expect(await status(o.id)).toBe(BookingStatus.DECLINED);
      const b = await prisma.booking.findUniqueOrThrow({ where: { id: o.id } });
      expect(b.declineReasonCode).toBeNull();
    });

    it('records a reason on the booking and in the audit trail', async () => {
      const o = await offer(me);
      await decline(o.id, { reasonCode: 'TOO_FAR' }).expect(204);

      const b = await prisma.booking.findUniqueOrThrow({ where: { id: o.id } });
      expect(b).toMatchObject({ status: 'DECLINED', declineReasonCode: 'TOO_FAR' });
      const event = await prisma.bookingEvent.findFirstOrThrow({ where: { bookingId: o.id } });
      expect(event).toMatchObject({ toStatus: 'DECLINED', reason: 'TOO_FAR' });
    });

    it('is success when repeated, and frees nothing twice', async () => {
      const o = await offer(me);
      await decline(o.id).expect(204);
      await decline(o.id).expect(204);
      expect(await prisma.bookingEvent.count({ where: { bookingId: o.id } })).toBe(1);
    });

    it('checks the reason against the configured list once ops has one', async () => {
      await platform.set(
        ConfigKey.DECLINE_REASONS,
        { TOO_FAR: { en: 'Too far' }, BUSY: { en: 'Busy' } },
        me.id,
      );
      const o = await offer(me);

      const bad = await decline(o.id, { reasonCode: 'NOT_LISTED' }).expect(400);
      expect(bad.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(await status(o.id)).toBe(BookingStatus.OFFERED);

      await decline(o.id, { reasonCode: 'BUSY' }).expect(204);
      expect(await status(o.id)).toBe(BookingStatus.DECLINED);
    });

    it('rejects a malformed reason code', async () => {
      const o = await offer(me);
      await decline(o.id, { reasonCode: 'too far!' }).expect(400);
    });

    it('answers OFFER_EXPIRED and OFFER_WITHDRAWN like accept does', async () => {
      const lapsed = await offer(me, { expiresInMin: -5 });
      expect((await decline(lapsed.id).expect(410)).body).toMatchObject({ code: 'OFFER_EXPIRED' });

      const pulled = await offer(me, { status: BookingStatus.CANCELLED_BY_OPS });
      expect((await decline(pulled.id).expect(409)).body).toMatchObject({
        code: 'OFFER_WITHDRAWN',
      });
    });

    it('will not turn an accepted booking into a decline', async () => {
      const o = await offer(me, { startsInH: 200 });
      await accept(o.id).expect(200);
      expect((await decline(o.id).expect(409)).body).toMatchObject({ code: 'OFFER_WITHDRAWN' });
      expect(await status(o.id)).toBe(BookingStatus.ACCEPTED);
    });
  });
});
