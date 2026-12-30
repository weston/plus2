import { useAuthStore } from '../stores/auth';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string | null;
  keepalive?: boolean;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

// Refresh is shared by the requests of a single sign-in. A late response
// from another sign-in must never update, revoke or borrow this session.
type Session = Pick<ReturnType<typeof useAuthStore.getState>, 'sessionId' | 'user' | 'refreshToken'>;
const sameSession = (session: Session) => {
  const auth = useAuthStore.getState();
  return session.sessionId === auth.sessionId && session.user?.id === auth.user?.id;
};
let refreshing: { id: number; token: string; promise: Promise<string | null> } | undefined;

async function refreshAccessToken(session: Session): Promise<string | null> {
  const { refreshToken, sessionId } = session;
  if (!refreshToken || !sameSession(session)) return null;
  if (refreshing && refreshing.id === sessionId && refreshing.token === refreshToken) return refreshing.promise;

  const current = () => sameSession(session) && useAuthStore.getState().refreshToken === refreshToken;
  const promise = (async () => {
    try {
      const response = await fetch(API_URL + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
        signal: globalThis.AbortSignal?.timeout?.(8000),
      });
      if (!response.ok) {
        if (response.status === 401 && current()) useAuthStore.getState().logout();
        return null;
      }
      const data = await response.json();
      if (!current() || !data.accessToken || !data.refreshToken) return null;
      useAuthStore.setState({ accessToken: data.accessToken, refreshToken: data.refreshToken });
      return data.accessToken as string;
    } catch {
      return null;
    }
  })();
  refreshing = { id: sessionId, token: refreshToken, promise };
  try {
    return await promise;
  } finally {
    if (refreshing?.promise === promise) refreshing = undefined;
  }
}

// Expiry is only a hint for scheduling renewal. The server still verifies
// the credential. Live, recording and HTTP requests share the same refresh.
export function gameSocketAuth(reply: (credentials: { token: string | null }) => void) {
  const { user, sessionId, accessToken, refreshToken } = useAuthStore.getState();
  if (!accessToken) return reply({ token: null });
  let expiresAt = 0;
  try {
    const encoded = accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(encoded));
    if (typeof exp === 'number') expiresAt = exp * 1000;
  } catch {
    // A stale or unreadable local token needs a fresh session credential.
  }
  if (expiresAt > Date.now()) return reply({ token: accessToken });
  const session = { user, sessionId, refreshToken };
  void refreshAccessToken(session).then(token => reply({
    token: sameSession(session) ? token : null,
  }));
}

async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, token } = options;

  const doFetch = (authToken?: string | null) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    return fetch(`${API_URL}${endpoint}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      keepalive: options.keepalive,
    });
  };

  const auth = useAuthStore.getState();
  // A fresh OAuth callback can supply a token before updating the store.
  const session = token && auth.accessToken === token
    ? { sessionId: auth.sessionId, user: auth.user, refreshToken: auth.refreshToken } : null;
  let response = await doFetch(token);

  // If the access token expired, transparently refresh once and retry.
  if (response.status === 401 && session && sameSession(session)) {
    const latest = useAuthStore.getState().accessToken;
    const next = latest !== token ? latest : await refreshAccessToken(session);
    if (next && sameSession(session)) response = await doFetch(next);
  }
  if (session && !sameSession(session)) throw new ApiError('Account changed.', 401);

  if (!response.ok) {
    const error = await response.json().catch(() => ({ message: 'Request failed' }));
    const message = Array.isArray(error?.message) ? error.message.join(' ') : error?.message;
    throw new ApiError(message || 'Request failed', response.status);
  }

  const result = await response.json() as T;
  if (session && !sameSession(session)) throw new ApiError('Account changed.', 401);
  return result;
}

// Auth API
export const authApi = {
  providers: () => request<{ google: boolean; wca: boolean }>('/auth/providers'),
  register: (email: string, username: string, password: string) =>
    request<{
      accessToken: string;
      refreshToken: string;
      user: {
        id: string;
        email: string;
        username: string;
        mmr: number;
        league: string;
        createdAt: string;
      };
    }>('/auth/register', {
      method: 'POST',
      body: { email, username, password },
    }),

  login: (email: string, password: string) =>
    request<{
      accessToken: string;
      refreshToken: string;
      user: {
        id: string;
        email: string;
        username: string;
        mmr: number;
        league: string;
        createdAt: string;
      };
    }>('/auth/login', {
      method: 'POST',
      body: { email, password },
    }),

  refresh: (refreshToken: string) =>
    request<{ accessToken: string; refreshToken: string }>('/auth/refresh', {
      method: 'POST',
      body: { refreshToken },
    }),

  // Short-lived token to carry the current account through a link OAuth round-trip.
  getLinkToken: (token: string) =>
    request<{ token: string }>('/auth/link-token', { token }),
};

// User preferences type
export interface UserPreferences {
  animationSpeed?: number;
  cubeColors?: Record<string, string>;
  ghostOptOut?: boolean;
  cubeLogo?: string | null;
}

// User profile type
export interface UserProfile {
  id: string;
  email?: string; // Self response only.
  username: string;
  mmr: number;
  league: string;
  country?: string;
  wcaId?: string | null;
  isAdmin?: boolean;
  createdAt: string;
  stats: Array<{
    id: string;
    puzzleSize: string;
    mmr: number;
    league: string;
    gamesPlayed: number;
    gamesWon: number;
    solvesCompleted: number;
    solvesWon: number;
    bestTimeMs: number | null;
    avgTimeMs: number | null;
    isProvisional: boolean;
  }>;
}

// Users API
export const usersApi = {
  getMe: (token: string) =>
    request<UserProfile>('/users/me', { token }),

  getProfileByUsername: (username: string) =>
    request<UserProfile>(`/users/profile/${username}`),

  updateUsername: (token: string, username: string) =>
    request('/users/me', {
      method: 'PATCH',
      token,
      body: { username },
    }),

  updateCountry: (token: string, country: string | null) =>
    request<{ country: string | null }>('/users/me/country', {
      method: 'PUT',
      token,
      body: { country },
    }),

  getConnections: (token: string) =>
    request<{ google: boolean; wca: boolean; wcaId: string | null }>('/users/me/connections', { token }),

  getPreferences: (token: string) =>
    request<UserPreferences>('/users/me/preferences', { token }),

  uploadLogo: (token: string, imageBase64: string) =>
    request<{ url: string }>('/users/me/logo', {
      method: 'POST',
      token,
      body: { imageBase64 },
    }),

  updatePreferences: (token: string, preferences: UserPreferences) =>
    request<UserPreferences>('/users/me/preferences', {
      method: 'PUT',
      token,
      body: preferences,
      keepalive: true,
    }),

  getMmrHistory: (userId: string) =>
    request<Array<{ date: string; mmr: number; matchId: string }>>(`/users/${userId}/mmr-history`),

  getSolveHistory: (userId: string, puzzleSize = '3x3') =>
    request<Array<{ date: string; timeMs: number; source: 'match' | 'solo' }>>(
      `/users/${userId}/solve-history?puzzleSize=${puzzleSize}`,
    ),

  getUserMatches: (userId: string, page = 1) =>
    request<{
      matches: Array<{
        id: string;
        puzzleSize: string;
        player1: { id: string; username: string };
        player2: { id: string; username: string };
        player1Score: number;
        player2Score: number;
        player1MmrBefore: number | null;
        player1MmrAfter: number | null;
        player2MmrBefore: number | null;
        player2MmrAfter: number | null;
        winnerId: string | null;
        status: string;
        createdAt: string;
        endedAt: string | null;
      }>;
      total: number;
    }>(`/users/${userId}/matches?page=${page}`),

  getGhostRecordingCount: (userId: string) =>
    request<{ count: number }>(`/users/${userId}/ghost-recordings`),

  getWcaRecords: (wcaId: string) =>
    request<{ wcaId: string; person: unknown; personalRecords: Record<string, { single?: { best: number }; average?: { best: number } }> | null }>(
      `/users/wca/${encodeURIComponent(wcaId)}/records`,
    ),

  // Major-championship podiums + best WCA record ever held, for badges.
  getChampionshipAchievements: (wcaId: string) =>
    request<import('@plus2/shared').WcaAchievements>(
      `/users/wca/${encodeURIComponent(wcaId)}/championships`,
    ),

  getAvailableGhostsCount: (token: string, ghostUserId: string, puzzleSize = '3x3') =>
    request<{ count: number }>(`/users/${ghostUserId}/available-ghosts?puzzleSize=${puzzleSize}`, { token }),

  getUserGhostRaces: (userId: string, page = 1) =>
    request<{
      races: Array<{
        id: string;
        type: 'ghost';
        role: 'racer' | 'ghost';
        puzzleSize: string;
        opponent: { id: string; username: string };
        myScore: number;
        opponentScore: number;
        won: boolean | null;
        outcome?: 'win' | 'draw' | 'loss';
        abandoned?: boolean;
        mmrBefore: number | null;
        mmrAfter: number | null;
        isOldGhost: boolean;
        createdAt: string;
      }>;
      total: number;
    }>(`/users/${userId}/ghost-races?page=${page}`),
};

// Cheating reports
export interface AdminReport {
  id: string;
  contextType: 'match' | 'ghost';
  matchId: string | null;
  ghostSessionId: string | null;
  reason: string | null;
  status: 'pending' | 'confirmed_cheating' | 'clean' | 'dismissed';
  createdAt: string;
  reportedUserId: string;
  reportedUsername: string;
  reportedMmr: number;
  reporterId: string;
  reporterUsername: string;
}

export const reportsApi = {
  create: (
    token: string,
    body: {
      reportedUserId: string;
      contextType: 'match' | 'ghost';
      matchId?: string;
      ghostSessionId?: string;
      reason?: string;
    },
  ) => request<{ id: string }>('/reports', { method: 'POST', token, body }),

  adminList: (token: string, status?: string) =>
    request<{ reports: AdminReport[] }>(`/reports/admin${status ? `?status=${status}` : ''}`, { token }),

  review: (token: string, id: string, status: string) =>
    request<{ id: string; status: string }>(`/reports/${id}`, { method: 'PATCH', token, body: { status } }),
};

// Keybindings API
export const keybindingsApi = {
  getProfiles: (token: string) =>
    request<
      Array<{
        id: string;
        name: string;
        isActive: boolean;
        bindings: Record<string, string>;
      }>
    >('/keybindings', { token }),

  getActive: (token: string) =>
    request<{
      id: string;
      name: string;
      isActive: boolean;
      bindings: Record<string, string>;
    }>('/keybindings/active', { token }),

  updateProfile: (token: string, id: string, updates: { name?: string; bindings?: Record<string, string> }) =>
    request(`/keybindings/${id}`, {
      method: 'PATCH',
      token,
      body: updates,
    }),

  activate: (token: string, id: string) =>
    request(`/keybindings/${id}/activate`, {
      method: 'POST',
      token,
    }),

  reset: (token: string, id: string) =>
    request(`/keybindings/${id}/reset`, {
      method: 'POST',
      token,
    }),
};

// Leaderboard API
export const leaderboardApi = {
  getGlobal: (page = 1, limit = 50) =>
    request<{
      entries: Array<{
        rank: number;
        userId: string;
        username: string;
        country?: string | null;
        mmr: number;
        league: string;
        gamesPlayed: number;
        gamesWon: number;
        winRate: number;
        bestTimeMs: number | null;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/leaderboard?page=${page}&limit=${limit}`),

  getShowcase: () =>
    request<{
      scramble: string;
      timeMs: number;
      username: string;
      moves: Array<{ move: string; tMs: number }>;
    } | null>('/leaderboard/showcase'),

  getByPuzzle: (puzzle: string, page = 1, limit = 50) =>
    request<{
      entries: Array<{
        rank: number;
        userId: string;
        username: string;
        country?: string | null;
        mmr: number;
        league: string;
        gamesPlayed: number;
        gamesWon: number;
        winRate: number;
        bestTimeMs: number | null;
      }>;
      total: number;
      page: number;
      pageSize: number;
      puzzleSize: string;
    }>(`/leaderboard/${puzzle}?page=${page}&limit=${limit}`),
};

// Match solve with moves
export interface MatchSolve {
  id: string;
  roundNumber: number;
  scramble: string;
  p1TimeMs: number | null;
  p1MoveCount: number;
  p1Moves: Array<{ seq: number; move: string; clientTs: number; serverTs: number }>;
  p1IsWinner: boolean;
  p1Status: string;
  p2TimeMs: number | null;
  p2MoveCount: number;
  p2Moves: Array<{ seq: number; move: string; clientTs: number; serverTs: number }>;
  p2IsWinner: boolean;
  p2Status: string;
}

// Match detail with solves
export interface MatchDetail {
  id: string;
  puzzleSize: string;
  player1: { id: string; username: string; mmr: number; league: string; cubeColors?: Record<string, string> | null; cubeLogo?: string | null };
  player2: { id: string; username: string; mmr: number; league: string; cubeColors?: Record<string, string> | null; cubeLogo?: string | null };
  player1Score: number;
  player2Score: number;
  player1MmrBefore: number;
  player1MmrAfter: number;
  player2MmrBefore: number;
  player2MmrAfter: number;
  winnerId: string;
  status: string;
  createdAt: string;
  startedAt: string;
  endedAt: string;
  solves: MatchSolve[];
}

// Ghost race type
export interface GhostRace {
  id: string;
  type: 'ghost';
  puzzleSize: string;
  ghostUser: { id: string; username: string };
  racerScore: number;
  ghostScore: number;
  racerWon: boolean | null;
  outcome?: 'win' | 'draw' | 'loss';
  abandoned?: boolean;
  racerMmrBefore: number;
  racerMmrAfter: number;
  ghostMmrAtRecording: number;
  isOldGhost: boolean;
  createdAt: string;
}

// Matches API
export const matchesApi = {
  getHistory: (token: string, page = 1) =>
    request<{
      matches: Array<{
        id: string;
        puzzleSize: string;
        player1: { id: string; username: string };
        player2: { id: string; username: string };
        player1Score: number;
        player2Score: number;
        winnerId: string;
        status: string;
        createdAt: string;
        endedAt: string;
      }>;
      total: number;
      page: number;
      pageSize: number;
    }>(`/matches?page=${page}`, { token }),

  getMatch: (id: string) =>
    request<MatchDetail>(`/matches/${id}`),

  getGhostRaces: (token: string, page = 1) =>
    request<{
      races: GhostRace[];
      total: number;
      page: number;
      pageSize: number;
    }>(`/matches/ghost-races?page=${page}`, { token }),
};

// A result event reports a single puzzle's rating. The account summary uses
// the highest played event and may be different.
let ratingRequest = 0;
export async function refreshGlobalRating() {
  const { user, accessToken } = useAuthStore.getState();
  if (!user || !accessToken) return;
  const requestId = ++ratingRequest;
  try {
    const profile = await usersApi.getMe(accessToken);
    const auth = useAuthStore.getState();
    if (requestId === ratingRequest && profile.id === user.id && auth.user?.id === user.id) {
      auth.updateUser({ mmr: profile.mmr, league: profile.league as typeof user.league });
    }
  } catch {
    // Keep the last verified account rating if the summary is unavailable.
  }
}
