import { Module } from '@nestjs/common';
import { databaseOptions } from './database/options';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { MatchmakingModule } from './matchmaking/matchmaking.module';
import { MatchesModule } from './matches/matches.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { KeybindingsModule } from './keybindings/keybindings.module';
import { HealthModule } from './health/health.module';
import { SoloModule } from './solo/solo.module';
import { ReportsModule } from './reports/reports.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        ...databaseOptions((name) => config.get<string>(name)),
        // Schema synchronization can strip SQLite's case-insensitive index.
        migrationsRun: true,
      }),
    }),
    AuthModule,
    UsersModule,
    MatchmakingModule,
    MatchesModule,
    LeaderboardModule,
    KeybindingsModule,
    HealthModule,
    SoloModule,
    ReportsModule,
  ],
})
export class AppModule {}
