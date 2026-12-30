const {test} = require('node:test');
const assert = require('node:assert/strict');
const {resolve} = require('node:path');
const {createRequire} = require('node:module');
const fromApi = createRequire(resolve(__dirname, '../package.json'));
const {DataSource} = fromApi('typeorm');
const shared = fromApi('@plus2/shared');
const dist = resolve(__dirname, '../dist');
const load = name => require(resolve(dist, name));
const {UsersService} = load('users/users.service');
const {MatchesService} = load('matches/matches.service');
const {SoloService} = load('solo/solo.service');
const {MatchmakingService} = load('matchmaking/matchmaking.service');
const {MatchmakingGateway} = load('matchmaking/matchmaking.gateway');
const {ReportsService} = load('reports/reports.service');
const {KeybindingsService} = load('keybindings/keybindings.service');
const {LeaderboardService} = load('leaderboard/leaderboard.service');
const size = '3x3';

function dataTest(title, exercise) {
  test(title, {timeout: 6000}, async (context) => {
    const ds = await new DataSource({
      type: 'better-sqlite3', database: ':memory:', migrationsRun: true, migrations: [dist + '/database/migrations/*.js'],
      entities: [dist + '/**/*.entity.js'],
    }).initialize();
    try {
      const repo = Object.fromEntries(ds.entityMetadatas.map(m => [m.name, ds.getRepository(m.target)]));
      const {User, UserPuzzleStats, Match, Solve, SoloSession, SoloSolve, GhostRace} = repo;
      const users = new UsersService(User, UserPuzzleStats, Match, Solve, SoloSession, SoloSolve);
      const matches = new MatchesService(Match, Solve, users);
      const solo = new SoloService(SoloSession, SoloSolve, Match, GhostRace, users);
      const queue = new MatchmakingService(User, UserPuzzleStats);
      const gateway = new MatchmakingGateway({}, queue, matches, solo, users, {});
      const reports = new ReportsService(repo.Report, User, Match, SoloSession);
      const keys = new KeybindingsService(repo.KeybindingProfile);
      const board = new LeaderboardService(User, UserPuzzleStats, ds);
      async function player(username) {
        const item = await User.save(User.create({username, email: username + '@example.invalid'}));
        for (const puzzle of shared.PUZZLE_SIZES) await users.getPuzzleStats(item.id, puzzle);
        return item.id;
      }
      const a = await player('TestOne');
      const b = await player('TestTwo');
      const game = () => matches.createMatch(a, b, size);
      const stats = id => users.getPuzzleStats(id, size);
      // Cancel deferred challenge expiry and round starts when the fixture ends.
      const timers = new Set();
      const schedule = global.setTimeout;
      context.mock.method(global, 'setTimeout', (...args) => {
        const timer = schedule(...args);
        timers.add(timer);
        return timer;
      });
      const sockets = new Map();
      gateway.server = {sockets, to: () => ({emit() {}})};
      function tab(userId) {
        const id = 'tab' + sockets.size;
        const socket = {
          userId, id, connected: true, messages: [], join() {}, leave() {},
          emit(kind, data) { this.messages.push({kind, data}); },
        };
        sockets.set(id, socket);
        return socket;
      }
      try {
        await exercise({repo, a, b, users, matches, solo, queue, gateway, reports, keys,
          board, game, stats, player, tab, context});
      } finally {
        for (const timer of timers) clearTimeout(timer);
        for (const group of [gateway.activeMatches, gateway.activeSoloSessions, gateway.activeGhostRaces]) {
          for (const state of group.values()) {
            for (const [key, value] of Object.entries(state)) {
              if (/(Timer|Timeout)$/.test(key)) clearTimeout(value);
            }
          }
          group.clear();
        }
      }
    } finally {
      await ds.destroy();
    }
  });
}

module.exports = { dataTest, shared, size, load };
