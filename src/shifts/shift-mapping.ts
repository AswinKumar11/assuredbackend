import { BookingStatus, ConfirmationResponse } from '@prisma/client';

export type ShiftPhase = 'UPCOMING' | 'CONFIRM_DUE' | 'CHECK_IN_OPEN' | 'ACTIVE' | 'COMPLETE';
export type ConfirmationState = 'PENDING' | 'CONFIRMED' | 'DECLINED';
export type ShiftLength = 'SHORT' | 'FULL_DAY';

const SHORT_SHIFT_MAX_MS = 4 * 3_600_000;

export const shiftLength = (startsAt: Date, endsAt: Date): ShiftLength =>
  endsAt.getTime() - startsAt.getTime() <= SHORT_SHIFT_MAX_MS ? 'SHORT' : 'FULL_DAY';

/** Chosen language when the row has one, English otherwise. Never an empty list or string. */
export const pickText = (language: string, en: string | null, ta: string | null): string | null =>
  (language === 'ta' ? ta || en : en) ?? null;

export const pickList = (language: string, en: string[], ta: string[]): string[] =>
  language === 'ta' && ta.length > 0 ? ta : en;

export interface PhaseInput {
  status: BookingStatus;
  now: Date;
  startsAt: Date;
  checkInOpensMinutesBefore: number;
  checkInClosesMinutesAfter: number;
  confirmation: ConfirmationState;
  confirmFrom: Date | null;
}

export const derivePhase = (input: PhaseInput): ShiftPhase => {
  if (input.status === BookingStatus.COMPLETED || input.status === BookingStatus.CHECKED_OUT) {
    return 'COMPLETE';
  }
  if (input.status === BookingStatus.CHECKED_IN) return 'ACTIVE';

  const opensAt = input.startsAt.getTime() - input.checkInOpensMinutesBefore * 60_000;
  const closesAt = input.startsAt.getTime() + input.checkInClosesMinutesAfter * 60_000;
  const now = input.now.getTime();

  if (now >= opensAt && now <= closesAt) return 'CHECK_IN_OPEN';
  if (
    input.confirmation === 'PENDING' &&
    input.confirmFrom !== null &&
    now >= input.confirmFrom.getTime()
  ) {
    return 'CONFIRM_DUE';
  }
  return 'UPCOMING';
};

const CONFIRMED_STATUSES: BookingStatus[] = [
  BookingStatus.CONFIRMED,
  BookingStatus.CHECKED_IN,
  BookingStatus.CHECKED_OUT,
  BookingStatus.COMPLETED,
];

export const deriveConfirmation = (
  status: BookingStatus,
  responses: ConfirmationResponse[],
): ConfirmationState => {
  if (responses.includes(ConfirmationResponse.DECLINED)) return 'DECLINED';
  if (CONFIRMED_STATUSES.includes(status) || responses.includes(ConfirmationResponse.CONFIRMED)) {
    return 'CONFIRMED';
  }
  return 'PENDING';
};
