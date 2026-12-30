import { DEFAULT_KEYBINDINGS, PUZZLE_SIZES, STARTING_MMR, getLeagueFromRating } from '@plus2/shared';
import { KeybindingProfile } from '../keybindings/keybinding-profile.entity';
import { User } from '../users/user.entity';
import { UserPuzzleStats } from '../users/user-puzzle-stats.entity';
import db from './data-source';

// Idempotently provision missing defaults without creating fake logins,
// ratings, matches or privileged accounts.
async function seed() {
  if (process.env.NODE_ENV === 'production') throw new Error('Seed is for local use only.');
  await db.initialize();
  try {
    await db.runMigrations();
    const count = await db.transaction(async (tx) => {
      const users = await tx.find(User, { select: { id: true } });
      for (const { id: userId } of users) {
        for (const puzzleSize of PUZZLE_SIZES) {
          if (!(await tx.existsBy(UserPuzzleStats, { userId, puzzleSize }))) {
            await tx.insert(UserPuzzleStats, { userId, puzzleSize, league: getLeagueFromRating(STARTING_MMR) });
          }
        }
        if (!(await tx.existsBy(KeybindingProfile, { userId }))) {
          await tx.insert(KeybindingProfile, {
            userId, name: 'Default', isActive: true, bindings: DEFAULT_KEYBINDINGS,
          });
        }
      }
      return users.length;
    });
    console.log('Checked puzzle and keybinding defaults for ' + count + ' accounts.');
  } finally {
    await db.destroy();
  }
}

seed().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
