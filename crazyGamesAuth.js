const jwt = require('jsonwebtoken');

// CrazyGames publishes a public key used to sign the JWT returned by
// SDK.user.getUserToken(). We cache it since it rotates rarely, but we
// refetch if verification fails in case it changed.
// Docs: https://docs.crazygames.com/sdk/html5-v2/user/
const PUBLIC_KEY_URL = 'https://sdk.crazygames.com/publicKey.json';

let cachedKey = null;
let cachedAt = 0;
const CACHE_MS = 60 * 60 * 1000; // 1 hour

async function fetchPublicKey(force = false) {
  if (!force && cachedKey && Date.now() - cachedAt < CACHE_MS) return cachedKey;
  const resp = await fetch(PUBLIC_KEY_URL);
  if (!resp.ok) throw new Error(`Failed to fetch CrazyGames public key: ${resp.status}`);
  const data = await resp.json();
  cachedKey = data.publicKey;
  cachedAt = Date.now();
  return cachedKey;
}

/**
 * Verifies a CrazyGames user token (JWT, RS256, 1hr lifetime).
 * Returns { userId, gameId, username, profilePictureUrl } on success,
 * or throws on invalid/expired token.
 */
async function verifyCrazyGamesToken(token) {
  let key = await fetchPublicKey();
  try {
    return jwt.verify(token, key, { algorithms: ['RS256'] });
  } catch (err) {
    // Key may have rotated — retry once with a forced refetch before giving up.
    key = await fetchPublicKey(true);
    return jwt.verify(token, key, { algorithms: ['RS256'] });
  }
}

module.exports = { verifyCrazyGamesToken };
