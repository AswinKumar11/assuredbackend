import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SupportConfigDto {
  @ApiPropertyOptional({ description: 'E.164. Also shown when SOS fails to send (SAFE-01)' })
  opsPhone?: string;
  @ApiPropertyOptional({ description: 'E.164' }) opsWhatsApp?: string;
  @ApiPropertyOptional({ description: 'E.164' }) womenSupportPhone?: string;
  @ApiPropertyOptional({ description: 'In the worker’s language' }) hoursLabel?: string;
}

export class FlagsConfigDto {
  @ApiProperty() reliability_visible: boolean;
  @ApiProperty({ enum: ['AGGREGATE', 'INDIVIDUAL', 'HIDDEN'] }) rating_display_mode: string;
  @ApiProperty() docs_in_app: boolean;
  @ApiProperty() crew_lead_enabled: boolean;
}

export class AttendanceConfigDto {
  @ApiProperty() geofenceRadiusM: number;
  @ApiProperty() accuracyThresholdM: number;
  @ApiProperty() checkInOpensMinutesBefore: number;
  @ApiProperty() noShowGraceMinutes: number;
  @ApiProperty() checkOutGraceMinutes: number;
}

export class LabelledCodeDto {
  @ApiProperty() code: string;
  @ApiProperty({ description: 'In the worker’s language' }) label: string;
}

export class ClientConfigResponse {
  @ApiProperty({ description: 'Increases on every change' }) version: number;
  @ApiProperty({ type: SupportConfigDto }) support: SupportConfigDto;
  @ApiProperty({ type: FlagsConfigDto }) flags: FlagsConfigDto;
  @ApiProperty({ type: AttendanceConfigDto }) attendance: AttendanceConfigDto;
  @ApiProperty({ type: [LabelledCodeDto] }) roles: LabelledCodeDto[];
  @ApiProperty({ type: [LabelledCodeDto] }) declineReasons: LabelledCodeDto[];
}
