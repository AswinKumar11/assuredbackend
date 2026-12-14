import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export const CONFIRMATION_PROMPTS = ['EVENING', 'MORNING'] as const;
export const CONFIRMATION_ANSWERS = ['YES', 'NO'] as const;

export class ConfirmAttendanceDto {
  @ApiProperty({ enum: CONFIRMATION_PROMPTS, description: 'CONF-01 evening, CONF-02 morning' })
  @IsIn(CONFIRMATION_PROMPTS)
  prompt: (typeof CONFIRMATION_PROMPTS)[number];

  @ApiProperty({ enum: CONFIRMATION_ANSWERS, description: 'NO is not a cancellation' })
  @IsIn(CONFIRMATION_ANSWERS)
  answer: (typeof CONFIRMATION_ANSWERS)[number];
}
