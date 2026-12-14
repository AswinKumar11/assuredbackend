import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { pickText } from '../shifts/shift-mapping';
import { ConfigKey, FeatureFlagKey } from './config-keys';
import { PlatformConfigService } from './config.service';
import { ClientConfigResponse, LabelledCodeDto } from './dto/client-config.dto';

type Localised = { en?: string; ta?: string };

const RATING_MODES = ['AGGREGATE', 'INDIVIDUAL', 'HIDDEN'];

/** A phone number or label that ops has not set is left out, so the app hides the control. */
const present = (value: unknown): value is string => typeof value === 'string' && value !== '';

@Injectable()
export class ClientConfigService {
  constructor(
    private readonly config: PlatformConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async forLanguage(language: string): Promise<ClientConfigResponse> {
    const [
      opsPhone,
      opsWhatsApp,
      womenSupportPhone,
      hoursLabel,
      ratingMode,
      declineReasons,
      geofenceRadiusM,
      accuracyThresholdM,
      checkInOpensMinutesBefore,
      noShowGraceMinutes,
      checkOutGraceMinutes,
      reliabilityVisible,
      docsInApp,
      crewLead,
      roles,
      version,
    ] = await Promise.all([
      this.config.get<string | null>(ConfigKey.SUPPORT_OPS_PHONE),
      this.config.get<string | null>(ConfigKey.SUPPORT_OPS_WHATSAPP),
      this.config.get<string | null>(ConfigKey.SUPPORT_WOMEN_PHONE),
      this.config.get<Localised | null>(ConfigKey.SUPPORT_HOURS_LABEL),
      this.config.get<string>(ConfigKey.RATING_DISPLAY_MODE),
      this.config.get<Record<string, Localised>>(ConfigKey.DECLINE_REASONS),
      this.config.getNumber(ConfigKey.GEOFENCE_RADIUS_M),
      this.config.getNumber(ConfigKey.LOCATION_ACCURACY_CEILING_M),
      this.config.getNumber(ConfigKey.CHECK_IN_WINDOW_BEFORE_MIN),
      this.config.getNumber(ConfigKey.NO_SHOW_GRACE_MIN),
      this.config.getNumber(ConfigKey.CHECK_OUT_WINDOW_AFTER_MIN),
      this.config.isEnabled(FeatureFlagKey.SCORE_VISIBLE_TO_WORKER),
      this.config.isEnabled(FeatureFlagKey.DOCUMENT_UPLOAD),
      this.config.isEnabled(FeatureFlagKey.CREW_LEAD),
      this.prisma.role.findMany({ where: { active: true }, orderBy: { code: 'asc' } }),
      this.version(),
    ]);

    const hours = hoursLabel
      ? pickText(language, hoursLabel.en ?? null, hoursLabel.ta ?? null)
      : null;

    return {
      version,
      support: {
        ...(present(opsPhone) && { opsPhone }),
        ...(present(opsWhatsApp) && { opsWhatsApp }),
        ...(present(womenSupportPhone) && { womenSupportPhone }),
        ...(present(hours) && { hoursLabel: hours }),
      },
      flags: {
        reliability_visible: reliabilityVisible,
        rating_display_mode: RATING_MODES.includes(ratingMode) ? ratingMode : 'AGGREGATE',
        docs_in_app: docsInApp,
        crew_lead_enabled: crewLead,
      },
      attendance: {
        geofenceRadiusM,
        accuracyThresholdM,
        checkInOpensMinutesBefore,
        noShowGraceMinutes,
        checkOutGraceMinutes,
      },
      roles: roles.map((r) => ({
        code: r.code,
        label: language === 'ta' ? r.labelTa : r.labelEn,
      })),
      // jsonb does not keep key order, so sort for a stable list.
      declineReasons: Object.entries(declineReasons)
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([code, label]): LabelledCodeDto[] => {
          const text = pickText(language, label.en ?? null, label.ta ?? null);
          return text ? [{ code, label: text }] : [];
        }),
    };
  }

  /**
   * Every ops write appends a ConfigAudit row, flags included, so the count
   * rises on every change. Row versions cover edits made outside the ops path.
   */
  private async version(): Promise<number> {
    const [rows, audits] = await Promise.all([
      this.prisma.config.aggregate({ _sum: { version: true } }),
      this.prisma.configAudit.count(),
    ]);
    return (rows._sum.version ?? 0) + audits;
  }
}
