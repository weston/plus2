# Google SSO & WCA integration — setup

Configure providers on the API. The web app reads `GET /api/auth/providers`
and shows the configured choices. An unconfigured provider's API route responds
with HTTP 503. For local testing without OAuth, use `npm run dev` with the
web client and API both on loopback. The development client offers local email
registration and login.

The browser goes from `GET /api/auth/{google,wca}` to the provider and back to
`GET /api/auth/{google,wca}/callback`. The API validates the signed state and signs
the player in or links the selected provider. `AuthForm` stores the returned
session, clears the callback URL and opens Play or the player's pending invite.
Use separate provider configurations for local development and deployed sites.

## Shared
- `WEB_URL` — the web app origin (default `http://localhost:3000`). Used for the
  post-login redirect.

## Google SSO
1. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client ID**
   (type: Web application).
2. Add an **Authorized redirect URI**:
   - local: `http://localhost:3001/api/auth/google/callback`
   - prod:  `https://<your-api-domain>/api/auth/google/callback`
3. Set on the API:
   ```
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_CALLBACK_URL=https://<your-api-domain>/api/auth/google/callback   # optional; defaults to localhost
   WEB_URL=https://<your-web-domain>
   ```
- Scopes used: `openid email profile`. New users are created with a unique
  username derived from their Google name/email + default stats & keybindings.

## WCA integration
1. worldcubeassociation.org → your account → **OAuth applications** → register an app.
2. Redirect URI:
   - local: `http://localhost:3001/api/auth/wca/callback`
   - prod:  `https://<your-api-domain>/api/auth/wca/callback`
3. Set on the API:
   ```
   WCA_CLIENT_ID=...
   WCA_CLIENT_SECRET=...
   WCA_CALLBACK_URL=https://<your-api-domain>/api/auth/wca/callback   # optional; defaults to localhost
   ```
- Scopes used: `public email`. Signing in with WCA links the user's `wcaId`
  (shown on their profile, linking to their WCA page).
- Official records are pulled from the **public** WCA API by id (no creds needed):
  `GET /api/users/wca/:wcaId/records` proxies
  `worldcubeassociation.org/api/v0/persons/:wcaId`.

## Existing accounts

Provider IDs take priority. When an email matches an existing account, automatic
linking requires a verified email from the provider. Otherwise the player must
sign in to the original account and link the provider from Settings. A player
who has only used OAuth must use an associated provider to sign in.
