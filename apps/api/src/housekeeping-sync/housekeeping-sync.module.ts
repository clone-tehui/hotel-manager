import { Module } from '@nestjs/common';
import { ApiKeyGuard } from '../api-keys/api-key.guard';
import { HousekeepingSyncController } from './housekeeping-sync.controller';
import { HousekeepingSyncService } from './housekeeping-sync.service';
import { HousekeepingDetailsController } from './housekeeping-details.controller';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Module({
  controllers: [HousekeepingSyncController, HousekeepingDetailsController],
  providers: [HousekeepingSyncService, ApiKeyGuard, JwtAuthGuard],
})
export class HousekeepingSyncModule {}
