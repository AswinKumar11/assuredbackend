import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class DeclineOfferDto {
  @ApiPropertyOptional({
    example: 'TOO_FAR',
    description: 'From the list served in GET /v1/config',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Z][A-Z0-9_]*$/)
  reasonCode?: string;
}
