import { hkdfSync, randomBytes } from 'node:crypto';

// Local instances without .env credentials get a new key on every process
// start. HTTP and Socket.IO must use the same access key in that process.
const localAccess = randomBytes(32).toString('base64url');

export function sessionKeys(env: NodeJS.ProcessEnv = process.env) {
  const { JWT_SECRET, JWT_REFRESH_SECRET, NODE_ENV } = env;
  if (NODE_ENV === 'production') {
    if (!JWT_SECRET?.trim()) throw new Error('JWT_SECRET must be set in production');
    if (!JWT_REFRESH_SECRET?.trim()) throw new Error('JWT_REFRESH_SECRET must be set in production');
  }
  const access = JWT_SECRET?.trim() ? JWT_SECRET : localAccess;
  // Older non-production installations have only the private access key.
  // Use a dedicated context so the two token types never share a signing key.
  const refresh = JWT_REFRESH_SECRET?.trim() ? JWT_REFRESH_SECRET :
    Buffer.from(hkdfSync('sha256', access, '', 'plus2/session-refresh/v1', 32)).toString('base64url');
  if (access === refresh) throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be different');
  return { access, refresh };
}
