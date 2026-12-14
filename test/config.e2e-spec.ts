import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { randomUUID } from 'node:crypto';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { TokenService } from '../src/auth/token.service';
import { PlatformConfigService } from '../src/config/config.service';
import { ConfigKey, FeatureFlagKey } from '../src/config/config-keys';
import { ClientConfigResponse } from '../src/config/dto/client-config.dto';
import { PrismaService } from '../src/prisma/prisma.service';

describe('GET /v1/config (e2e)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let platform: PlatformConfigService;

  const run = randomUUID().slice(0, 8);
  const roleCode = `E2E_ROLE_${run}`;
  const server = () => app.getHttpServer();
  const actorId = randomUUID();
  const touched = Object.values(ConfigKey).filter(
    (k) =>
      k.startsWith('support.') ||
      k === ConfigKey.DECLINE_REASONS ||
      k === ConfigKey.RATING_DISPLAY_MODE,
  );

  let token: string;
  let workerId: string;

  const get = () => request(server()).get('/v1/config').set('Authorization', `Bearer ${token}`);
  const body = async () => (await get().expect(200)).body as ClientConfigResponse;

  const reset = async () => {
    await prisma.config.deleteMany({ where: { key: { in: touched } } });
    await prisma.featureFlag.deleteMany({ where: { key: FeatureFlagKey.CREW_LEAD } });
    await app
      .get(PlatformConfigService)
      ['redis'].del(...touched.map((k) => `config:${k}`), `config:${FeatureFlagKey.CREW_LEAD}`);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    platform = app.get(PlatformConfigService);

    await reset();
    const worker = await prisma.worker.create({
      data: { phone: `+9193${Math.floor(10_000_000 + Math.random() * 89_999_999)}` },
    });
    workerId = worker.id;
    token = (await app.get(TokenService).issueSession(worker.id, `device-${randomUUID()}`))
      .accessToken;
    await prisma.role.create({
      data: { code: roleCode, labelEn: 'Kitchen helper', labelTa: 'சமையலறை உதவியாளர்' },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await reset();
      await prisma.configAudit.deleteMany({ where: { actorId } });
      await prisma.role.deleteMany({ where: { code: roleCode } });
      await prisma.worker.deleteMany({ where: { id: workerId } });
    }
    await app?.close();
  });

  it('requires a session', async () => {
    await request(server()).get('/v1/config').expect(401);
  });

  it('serves defaults: no support block, flags off, attendance from config', async () => {
    const config = await body();

    expect(config.support).toEqual({});
    expect(config.flags).toEqual({
      reliability_visible: false,
      rating_display_mode: 'AGGREGATE',
      docs_in_app: false,
      crew_lead_enabled: false,
    });
    expect(config.attendance).toEqual({
      geofenceRadiusM: 150,
      accuracyThresholdM: 100,
      checkInOpensMinutesBefore: 30,
      noShowGraceMinutes: 30,
      checkOutGraceMinutes: 120,
    });
    expect(config.declineReasons).toEqual([]);
    expect(config.roles).toContainEqual({ code: roleCode, label: 'Kitchen helper' });
    expect(JSON.stringify(config)).not.toContain('browse');
  });

  it('includes support details once ops sets them, in the worker’s language', async () => {
    await platform.set(ConfigKey.SUPPORT_OPS_PHONE, '+914652000000', actorId);
    await platform.set(ConfigKey.SUPPORT_OPS_WHATSAPP, '+914652000000', actorId);
    await platform.set(
      ConfigKey.SUPPORT_HOURS_LABEL,
      { en: '8 AM to 8 PM, every day', ta: 'காலை 8 முதல் இரவு 8 வரை' },
      actorId,
    );
    await platform.set(
      ConfigKey.DECLINE_REASONS,
      { TOO_FAR: { en: 'Too far', ta: 'மிக தொலைவு' }, BUSY: { en: 'Busy' } },
      actorId,
    );

    const english = await body();
    expect(english.support).toEqual({
      opsPhone: '+914652000000',
      opsWhatsApp: '+914652000000',
      hoursLabel: '8 AM to 8 PM, every day',
    });
    expect(english.declineReasons).toEqual([
      { code: 'BUSY', label: 'Busy' },
      { code: 'TOO_FAR', label: 'Too far' },
    ]);

    await prisma.worker.update({ where: { id: workerId }, data: { languagePref: 'ta' } });
    const tamil = await body();
    expect(tamil.support.hoursLabel).toBe('காலை 8 முதல் இரவு 8 வரை');
    expect(tamil.declineReasons).toEqual([
      { code: 'BUSY', label: 'Busy' },
      { code: 'TOO_FAR', label: 'மிக தொலைவு' },
    ]);
    expect(tamil.roles).toContainEqual({ code: roleCode, label: 'சமையலறை உதவியாளர்' });
  });

  it('raises the version on every change, flag changes included', async () => {
    const before = (await body()).version;

    await platform.setFlag(FeatureFlagKey.CREW_LEAD, true, actorId);
    const afterFlag = await body();
    expect(afterFlag.flags.crew_lead_enabled).toBe(true);
    expect(afterFlag.version).toBeGreaterThan(before);

    await platform.set(ConfigKey.RATING_DISPLAY_MODE, 'HIDDEN', actorId);
    const afterMode = await body();
    expect(afterMode.flags.rating_display_mode).toBe('HIDDEN');
    expect(afterMode.version).toBeGreaterThan(afterFlag.version);
  });

  it('falls back to AGGREGATE when the stored rating mode is not a known one', async () => {
    await platform.set(ConfigKey.RATING_DISPLAY_MODE, 'SOMETHING_NEW', actorId);
    expect((await body()).flags.rating_display_mode).toBe('AGGREGATE');
  });
});
