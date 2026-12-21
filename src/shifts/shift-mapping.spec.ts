import { BookingStatus, ConfirmationResponse } from '@prisma/client';

import { formatIst, startOfIstDay } from './ist';
import {
  deriveConfirmation,
  derivePhase,
  PhaseInput,
  pickList,
  pickText,
  shiftLength,
} from './shift-mapping';

describe('IST formatting', () => {
  it('prints an explicit +05:30 offset', () => {
    expect(formatIst(new Date('2026-11-19T00:00:00Z'))).toBe('2026-11-19T05:30:00+05:30');
  });

  it('finds the start of the IST day, not the UTC day', () => {
    expect(startOfIstDay(new Date('2026-11-18T20:00:00Z')).toISOString()).toBe(
      '2026-11-18T18:30:00.000Z',
    );
    expect(startOfIstDay(new Date('2026-11-18T10:00:00Z')).toISOString()).toBe(
      '2026-11-17T18:30:00.000Z',
    );
  });
});

describe('derivePhase', () => {
  const startsAt = new Date('2026-11-18T11:00:00+05:30');
  const base: PhaseInput = {
    status: BookingStatus.CONFIRMED,
    now: new Date('2026-11-18T08:00:00+05:30'),
    startsAt,
    checkInOpensMinutesBefore: 30,
    checkInClosesMinutesAfter: 60,
    confirmation: 'CONFIRMED',
    confirmFrom: null,
  };
  const at = (iso: string, extra: Partial<PhaseInput> = {}) =>
    derivePhase({ ...base, now: new Date(iso), ...extra });

  it('is UPCOMING well before the window', () => {
    expect(at('2026-11-18T08:00:00+05:30')).toBe('UPCOMING');
  });

  it('opens check-in exactly checkInOpensMinutesBefore before the start', () => {
    expect(at('2026-11-18T10:29:59+05:30')).toBe('UPCOMING');
    expect(at('2026-11-18T10:30:00+05:30')).toBe('CHECK_IN_OPEN');
  });

  it('closes check-in after the grace window', () => {
    expect(at('2026-11-18T12:00:00+05:30')).toBe('CHECK_IN_OPEN');
    expect(at('2026-11-18T12:00:01+05:30')).toBe('UPCOMING');
  });

  it('is CONFIRM_DUE only while the confirmation is still pending', () => {
    const confirmFrom = new Date('2026-11-17T18:00:00+05:30');
    const now = '2026-11-17T20:00:00+05:30';
    expect(at(now, { confirmation: 'PENDING', confirmFrom })).toBe('CONFIRM_DUE');
    expect(at(now, { confirmation: 'CONFIRMED', confirmFrom })).toBe('UPCOMING');
    expect(at('2026-11-17T17:00:00+05:30', { confirmation: 'PENDING', confirmFrom })).toBe(
      'UPCOMING',
    );
  });

  it('prefers an open check-in window over a pending confirmation', () => {
    expect(
      at('2026-11-18T10:45:00+05:30', {
        confirmation: 'PENDING',
        confirmFrom: new Date('2026-11-17T18:00:00+05:30'),
      }),
    ).toBe('CHECK_IN_OPEN');
  });

  it('follows the booking once the worker is checked in or out', () => {
    expect(at('2026-11-18T11:30:00+05:30', { status: BookingStatus.CHECKED_IN })).toBe('ACTIVE');
    expect(at('2026-11-18T19:00:00+05:30', { status: BookingStatus.CHECKED_OUT })).toBe('COMPLETE');
    expect(at('2026-11-18T19:00:00+05:30', { status: BookingStatus.COMPLETED })).toBe('COMPLETE');
  });
});

describe('deriveConfirmation', () => {
  it('is PENDING for an accepted booking with no answer', () => {
    expect(deriveConfirmation(BookingStatus.ACCEPTED, [ConfirmationResponse.NO_RESPONSE])).toBe(
      'PENDING',
    );
  });

  it('treats a decline as final over everything else', () => {
    expect(
      deriveConfirmation(BookingStatus.CONFIRMED, [
        ConfirmationResponse.CONFIRMED,
        ConfirmationResponse.DECLINED,
      ]),
    ).toBe('DECLINED');
  });

  it('is CONFIRMED from the booking status or a confirmed response', () => {
    expect(deriveConfirmation(BookingStatus.CONFIRMED, [])).toBe('CONFIRMED');
    expect(deriveConfirmation(BookingStatus.ACCEPTED, [ConfirmationResponse.CONFIRMED])).toBe(
      'CONFIRMED',
    );
  });
});

describe('labels and length', () => {
  it('falls back to English when the Tamil text is missing or empty', () => {
    expect(pickText('ta', 'Anna Nagar', null)).toBe('Anna Nagar');
    expect(pickText('ta', 'Anna Nagar', '')).toBe('Anna Nagar');
    expect(pickText('ta', 'Anna Nagar', 'அண்ணா நகர்')).toBe('அண்ணா நகர்');
    expect(pickText('hi', 'Anna Nagar', 'அண்ணா நகர்')).toBe('Anna Nagar');
    expect(pickText('en', null, null)).toBeNull();
  });

  it('falls back to the English list when there is no Tamil one', () => {
    expect(pickList('ta', ['Black trousers'], [])).toEqual(['Black trousers']);
    expect(pickList('ta', ['Black trousers'], ['கருப்பு'])).toEqual(['கருப்பு']);
  });

  it('calls up to four hours SHORT and anything longer FULL_DAY', () => {
    const start = new Date('2026-11-18T10:00:00Z');
    expect(shiftLength(start, new Date('2026-11-18T14:00:00Z'))).toBe('SHORT');
    expect(shiftLength(start, new Date('2026-11-18T14:01:00Z'))).toBe('FULL_DAY');
  });
});
