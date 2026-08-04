# SANDRIX Backend — Phase 1: Accounts + Wallets

Identity, persistent accounts, and a real (server-authoritative, ledgered)
cash + diamonds economy, built to match CrazyGames' account-integration
requirements from day one.

## Why it's built this way

CrazyGames' docs (docs.crazygames.com) are explicit on a few points that shaped
this:

- **No custom login screen.** Games should let people play as guest by
  default and not build separate email/password/Google/Facebook sign-in —
  use the CrazyGames account system instead, since ~35M+ players already
  have one.
- **Identity via signed JWT.** `SDK.user.getUserToken()` gives a 1-hour JWT
  (`userId`, `username`, `profilePictureUrl`) that your server verifies
  against CrazyGames' public key at `https://sdk.crazygames.com/publicKey.json`.
- **Guests must still work.** Anyone not signed into CrazyGames plays as a
  guest, identified by a client-generated id, with the option to link into
  a real CrazyGames account later.
- **Real-money purchases aren't a native CrazyGames feature.** If diamonds
  are ever sold for real money, it goes through Xsolla, tied to the
  CrazyGames `userId` — that requires contacting CrazyGames to provision
  it. Nothing here implements payments; the diamond economy for now is
  earn-only (missions, achievements, leveling), which is the safe default
  until that's set up.

So: no signup/login routes exist. Identity is resolved automatically on
every request from either a CrazyGames token or a guest id header.

## Setup

1. **Create a free Supabase project** at supabase.com.
2. In the Supabase SQL editor, run `schema.sql` from this folder.
3. Copy `.env.example` to `.env` and fill in:
   - `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` — both under
     Project Settings → API. **Service role key is secret** — server only,
     never sent to the browser.
4. `npm install`
5. `npm start` — server runs on `PORT` (default 3000).

## What's included

- `schema.sql` — `users`, `wallets`, `currency_transactions` (audit ledger),
  and an atomic `adjust_wallet()` Postgres function so balances can never
  go negative or get corrupted by concurrent requests.
- `middleware/identify.js` — resolves `req.player` from a CrazyGames token
  or guest id, auto-creating the account + wallet on first contact, and
  merging a guest account into a CrazyGames account the first time that
  guest signs in (per CrazyGames' account-linking guidance).
- `routes/player.js` — `GET /api/me`
- `routes/wallet.js` — `GET /api/wallet`, `POST /api/wallet/spend`
- `lib/wallet.js` — `grantCurrency()` / `spendCurrency()` helpers for game
  logic to call server-side (mission rewards, shop purchases, penalties).
  **Deliberately not exposed as a client-callable "grant" route** — if
  crediting currency were a public endpoint, anyone could just call it to
  give themselves diamonds.
- `public/crazyGamesClient.js` — frontend helper: initializes the SDK,
  manages the guest id, and wraps `fetch` so every call to `/api/*`
  automatically carries the right identity header.

## Wiring into the game frontend

In `index-3.html` (or wherever the game boots), before your existing code:

```html
<script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>
<script src="/crazyGamesClient.js"></script>
```

Then on load:

```js
const identity = await SandrixCG.init();
const me = await SandrixCG.apiFetch('/api/me');
// me.wallet.cash, me.wallet.diamonds, me.username, me.isGuest
```

To spend currency (e.g. a shop purchase later):

```js
await SandrixCG.apiFetch('/api/wallet/spend', {
  method: 'POST',
  body: JSON.stringify({ currency: 'diamonds', amount: 100, reason: 'shop:cosmetic_042' }),
});
```

Note this doesn't touch the live socket.io game loop yet — that integration
(persisting match results, awarding cash/diamonds for missions, linking
`req.player.id` to socket connections) is Phase 2 (lobby) and Phase 3
(modes/levels), since those need the matchmaking layer this foundation
was built to support.

## Also required for CrazyGames submission (not code — process)

- Full SDK integration eventually needs gameplay start/stop events and
  loading start/stop events wired into the actual game loop (Basic Launch
  disables ads until you do this).
- If diamonds are ever sold for real money, contact CrazyGames to
  provision Xsolla before building any payment UI.
