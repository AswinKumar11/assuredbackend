import { Global, Module } from '@nestjs/common';

import { ClientConfigService } from './client-config.service';
import { ConfigController } from './config.controller';
import { PlatformConfigService } from './config.service';

@Global()
@Module({
  controllers: [ConfigController],
  providers: [PlatformConfigService, ClientConfigService],
  exports: [PlatformConfigService],
})
export class AppConfigModule {}
