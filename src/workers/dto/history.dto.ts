import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export const HISTORY_DEFAULT_LIMIT = 20;
export const HISTORY_MAX_LIMIT = 50;

export class HistoryQuery {
  @ApiPropertyOptional({ description: 'The nextCursor of the previous page' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: HISTORY_MAX_LIMIT, default: HISTORY_DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HISTORY_MAX_LIMIT)
  limit?: number;
}

export class HistoryItemDto {
  @ApiProperty() id: string;
  @ApiProperty() roleLabel: string;
  @ApiProperty({ nullable: true }) venueName: string | null;
  @ApiProperty() startsAt: string;
  @ApiProperty() endsAt: string;
  @ApiProperty({ enum: ['COMPLETED', 'NO_SHOW', 'DISPUTED'] }) outcome: string;
  @ApiProperty({
    nullable: true,
    description: 'Integer paise; null for a no-show or while settling',
  })
  payPaise: number | null;
  @ApiProperty({ nullable: true, description: 'Present when outcome is NO_SHOW' })
  noShowReason: string | null;
}

export class HistoryResponse {
  @ApiProperty({ type: [HistoryItemDto], description: 'Newest first' }) items: HistoryItemDto[];
  @ApiProperty({ nullable: true, description: 'null on the last page' }) nextCursor: string | null;
}
