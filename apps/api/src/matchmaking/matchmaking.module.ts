import { sessionKeys } from '../auth/session-keys';
import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtModule } from '@nestjs/jwt';
import { MatchmakingGateway } from './matchmaking.gateway';
import { MatchmakingService } from './matchmaking.service';
import { User } from '../users/user.entity';
import { UserPuzzleStats } from '../users/user-puzzle-stats.entity';
import { MatchesModule } from '../matches/matches.module';
import { UsersModule } from '../users/users.module';
import { SoloModule } from '../solo/solo.module';
import { ChatModule } from '../chat/chat.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserPuzzleStats]),
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: sessionKeys().access,
      }),
    }),
    forwardRef(() => MatchesModule),
    forwardRef(() => SoloModule),
    forwardRef(() => UsersModule),
    ChatModule,
  ],
  providers: [MatchmakingGateway, MatchmakingService],
  exports: [MatchmakingService],
})
export class MatchmakingModule {}
