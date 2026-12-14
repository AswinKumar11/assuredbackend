import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class OfferDto {
  @ApiProperty() id: string;
  @ApiProperty() roleCode: string;
  @ApiProperty() roleLabel: string;
  @ApiProperty({ description: 'Locality only, never an address (OFFER-09)' }) areaLabel: string;
  @ApiProperty() startsAt: string;
  @ApiProperty() endsAt: string;
  @ApiProperty({ description: 'Integer paise' }) payPaise: number;
  @ApiProperty() replyBy: string;
  @ApiProperty() headcountBooked: number;
  @ApiProperty({ enum: ['SHORT', 'FULL_DAY'] }) shiftLength: string;
  @ApiProperty() verifiedVenue: boolean;
  @ApiProperty({ enum: ['WOMEN_ONLY', 'WOMEN_PREFERRED'], nullable: true })
  womenFlag: string | null;
  @ApiProperty({ type: [String] }) requirements: string[];
  @ApiProperty({ nullable: true }) transportTerms: string | null;
}

export class BookingDto {
  @ApiProperty() id: string;
  @ApiProperty() roleCode: string;
  @ApiProperty() roleLabel: string;
  @ApiProperty() areaLabel: string;
  @ApiProperty() venueName: string;
  @ApiProperty() venueLat: number;
  @ApiProperty() venueLng: number;
  @ApiPropertyOptional({ nullable: true }) distanceKm: number | null;
  @ApiProperty() startsAt: string;
  @ApiProperty() endsAt: string;
  @ApiProperty({ description: 'Integer paise' }) payPaise: number;
  @ApiProperty({ enum: ['UPCOMING', 'CONFIRM_DUE', 'CHECK_IN_OPEN', 'ACTIVE', 'COMPLETE'] })
  phase: string;
  @ApiProperty({ enum: ['PENDING', 'CONFIRMED', 'DECLINED'] }) confirmation: string;
  @ApiProperty({ nullable: true }) confirmFrom: string | null;
  @ApiProperty({ nullable: true }) checkedInAt: string | null;
  @ApiProperty({ nullable: true }) checkedOutAt: string | null;
}

export class ShiftsResponse {
  @ApiProperty({ description: 'Server clock; the app counts down from this, not the phone' })
  serverTime: string;
  @ApiProperty({ type: [OfferDto], description: 'Soonest replyBy first' }) offers: OfferDto[];
  @ApiProperty({ type: [BookingDto], description: 'Soonest startsAt first' })
  bookings: BookingDto[];
}
