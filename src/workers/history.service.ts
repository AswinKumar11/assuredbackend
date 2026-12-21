import { Injectable } from '@nestjs/common';
import { BookingStatus, DisputeState, Prisma } from '@prisma/client';

import { PlatformConfigService } from '../config/config.service';
import { ConfigKey } from '../config/config-keys';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../shared/errors/app.exception';
import { ErrorCode } from '../shared/errors/error-codes';
import { formatIst, startOfIstDay } from '../shifts/ist';
import { pickText } from '../shifts/shift-mapping';
import {
  HISTORY_DEFAULT_LIMIT,
  HistoryItemDto,
  HistoryQuery,
  HistoryResponse,
} from './dto/history.dto';

const DEFAULT_NO_SHOW_REASON = 'NO_CHECK_IN';
const OPEN_DISPUTE: DisputeState[] = [DisputeState.OPEN, DisputeState.IN_REVIEW];

type ReasonLabels = Record<string, { en?: string; ta?: string }>;

interface Cursor {
  startsAt: string;
  id: string;
}

export const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');

export const decodeCursor = (raw: string): Cursor => {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof parsed.id === 'string' && !Number.isNaN(new Date(parsed.startsAt).getTime())) {
      return parsed;
    }
  } catch {
    // falls through to the refusal below
  }
  throw new AppException(ErrorCode.VALIDATION_FAILED, 'cursor is not valid');
};

const historyInclude = {
  requirement: { include: { company: true } },
  disputes: { where: { state: { in: OPEN_DISPUTE } }, select: { id: true } },
  events: {
    where: { toStatus: BookingStatus.NO_SHOW },
    orderBy: { occurredAt: 'desc' },
    take: 1,
  },
} satisfies Prisma.BookingInclude;

@Injectable()
export class WorkerHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: PlatformConfigService,
  ) {}

  async list(workerId: string, query: HistoryQuery): Promise<HistoryResponse> {
    const limit = query.limit ?? HISTORY_DEFAULT_LIMIT;
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const today = startOfIstDay(new Date());

    const worker = await this.prisma.worker.findUnique({
      where: { id: workerId },
      select: { languagePref: true },
    });
    if (!worker) throw new AppException(ErrorCode.NOT_FOUND, 'Worker not found');
    const language = worker.languagePref;

    // Today's finished shifts are still on Home; a no-show is history at once.
    const past: Prisma.BookingWhereInput = {
      OR: [
        { status: BookingStatus.NO_SHOW },
        {
          status: { in: [BookingStatus.COMPLETED, BookingStatus.CHECKED_OUT] },
          requirement: { endsAt: { lt: today } },
        },
      ],
    };

    const after: Prisma.BookingWhereInput = cursor
      ? {
          OR: [
            { requirement: { startsAt: { lt: new Date(cursor.startsAt) } } },
            { requirement: { startsAt: new Date(cursor.startsAt) }, id: { lt: cursor.id } },
          ],
        }
      : {};

    const rows = await this.prisma.booking.findMany({
      where: { AND: [{ workerId }, past, after] },
      include: historyInclude,
      orderBy: [{ requirement: { startsAt: 'desc' } }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const reasons = page.some((r) => r.status === BookingStatus.NO_SHOW)
      ? await this.config.get<ReasonLabels>(ConfigKey.NO_SHOW_REASONS)
      : {};
    const roles = await this.prisma.role.findMany({
      where: { code: { in: [...new Set(page.map((r) => r.requirement.role))] } },
    });

    const items = page.map((row): HistoryItemDto => {
      const { requirement } = row;
      const role = roles.find((r) => r.code === requirement.role);
      const disputed = row.disputes.length > 0;
      const noShow = row.status === BookingStatus.NO_SHOW;

      let noShowReason: string | null = null;
      if (noShow) {
        const code = row.noShowReasonCode ?? DEFAULT_NO_SHOW_REASON;
        const label = reasons[code];
        noShowReason =
          (label ? pickText(language, label.en ?? null, label.ta ?? null) : null) ??
          row.events[0]?.reason ??
          code;
      }

      return {
        id: row.id,
        roleLabel: role ? (language === 'ta' ? role.labelTa : role.labelEn) : requirement.role,
        venueName: requirement.company.name,
        startsAt: formatIst(requirement.startsAt),
        endsAt: formatIst(requirement.endsAt),
        outcome: disputed ? 'DISPUTED' : noShow ? 'NO_SHOW' : 'COMPLETED',
        payPaise: row.status === BookingStatus.COMPLETED && !disputed ? requirement.payPaise : null,
        noShowReason,
      };
    });

    const last = page[page.length - 1];
    return {
      items,
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ startsAt: last.requirement.startsAt.toISOString(), id: last.id })
          : null,
    };
  }
}
