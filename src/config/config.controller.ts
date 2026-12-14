import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';

import { PrismaService } from '../prisma/prisma.service';
import { CurrentPrincipal, Principal } from '../shared/auth/current-principal';
import { Roles } from '../shared/auth/roles.decorator';
import { ClientConfigService } from './client-config.service';
import { ClientConfigResponse } from './dto/client-config.dto';

@ApiTags('config')
@Controller('config')
export class ConfigController {
  constructor(
    private readonly clientConfig: ClientConfigService,
    private readonly prisma: PrismaService,
  ) {}

  /** Versioned config the client fetches on launch (TRD §12). */
  @Get()
  @Roles('worker', 'ops')
  @ApiOkResponse({ type: ClientConfigResponse })
  async getConfig(@CurrentPrincipal() principal: Principal): Promise<ClientConfigResponse> {
    let language = 'en';
    if (principal.role === 'worker') {
      const worker = await this.prisma.worker.findUnique({
        where: { id: principal.sub },
        select: { languagePref: true },
      });
      language = worker?.languagePref ?? 'en';
    }
    return this.clientConfig.forLanguage(language);
  }
}
