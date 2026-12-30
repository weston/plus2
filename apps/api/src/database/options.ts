import { DataSourceOptions } from 'typeorm';

export function databaseOptions(get: (name: string) => string | undefined): DataSourceOptions {
  const common = {
    entities: [__dirname + '/../**/*.entity{.ts,.js}'],
    migrations: [__dirname + '/migrations/*{.ts,.js}'],
    logging: get('NODE_ENV') === 'development',
    migrationsRun: false,
    synchronize: false,
  };
  const type = get('DB_TYPE') || 'sqlite';
  if (type === 'sqlite') {
    return { ...common, type: 'better-sqlite3', database: get('DB_DATABASE') || 'plus2.db' };
  }
  if (type !== 'postgres') throw new Error('DB_TYPE must be sqlite or postgres');
  const host = get('DB_HOST') || 'localhost';
  const local = ['localhost', '127.0.0.1', '::1'].includes(host) || host.startsWith('/');
  return {
    ...common,
    type,
    host,
    port: Number(get('DB_PORT') || 5432),
    username: get('DB_USERNAME') || 'postgres',
    password: get('DB_PASSWORD') || 'postgres',
    database: get('DB_DATABASE') || 'plus2',
    ssl: local ? false : { rejectUnauthorized: false },
  };
}
