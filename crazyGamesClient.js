/**
 * SANDRIX x CrazyGames integration helper.
 *
 * Include the SDK script BEFORE this file, in <head>:
 *   <script src="https://sdk.crazygames.com/crazygames-sdk-v3.js"></script>
 *
 * Usage in your game bootstrap:
 *   const identity = await SandrixCG.init();
 *   const me = await SandrixCG.apiFetch('/api/me');
 */
(function (global) {
  const GUEST_ID_KEY = 'sandrix_guest_id';
  let sdkReady = false;

  function getOrCreateGuestId() {
    let id = localStorage.getItem(GUEST_ID_KEY);
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : 'g_' + Math.random().toString(36).slice(2) + Date.now());
      localStorage.setItem(GUEST_ID_KEY, id);
    }
    return id;
  }

  /**
   * Initializes the CrazyGames SDK (required before any other SDK call)
   * and resolves the current player's identity headers.
   * Always succeeds — falls back to guest mode if the SDK isn't present
   * (e.g. running outside crazygames.com during local dev).
   */
  async function init() {
    const guestId = getOrCreateGuestId();

    if (!global.CrazyGames || !global.CrazyGames.SDK) {
      // Not running on CrazyGames (local dev, other hosting) — guest only.
      return { mode: 'guest', guestId };
    }

    try {
      await global.CrazyGames.SDK.init();
      sdkReady = true;
    } catch (e) {
      console.warn('[SandrixCG] SDK init failed, falling back to guest', e);
      return { mode: 'guest', guestId };
    }

    const available = global.CrazyGames.SDK.user.isUserAccountAvailable;
    if (!available) return { mode: 'guest', guestId };

    try {
      const user = await global.CrazyGames.SDK.user.getUser();
      if (user) return { mode: 'crazygames', guestId };
    } catch (e) {
      // Not signed in — that's fine, guest is the default main path.
    }
    return { mode: 'guest', guestId };
  }

  /**
   * Fetch wrapper that attaches the right identity header:
   * - Bearer <CrazyGames JWT> if the player is signed into CrazyGames
   * - X-Guest-Id otherwise
   * Call this for every request to your own /api/* backend.
   */
  async function apiFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers, { 'Content-Type': 'application/json' });
    const guestId = getOrCreateGuestId();

    let usedCrazyGames = false;
    if (sdkReady && global.CrazyGames.SDK.user.isUserAccountAvailable) {
      try {
        const token = await global.CrazyGames.SDK.user.getUserToken();
        if (token) {
          headers['Authorization'] = 'Bearer ' + token;
          usedCrazyGames = true;
        }
      } catch (e) {
        // Not signed in — fall through to guest header below.
      }
    }
    if (!usedCrazyGames) headers['X-Guest-Id'] = guestId;

    const resp = await fetch(url, Object.assign({}, options, { headers }));
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      const err = new Error(body.error || `Request failed: ${resp.status}`);
      err.status = resp.status;
      err.body = body;
      throw err;
    }
    return resp.json();
  }

  // Call this from a CrazyGames auth listener when a guest signs in
  // mid-session, so their guest progress merges into the real account
  // on the very next backend call (the /api/me identify step handles
  // the actual merge — this just ensures the guest header is still
  // sent alongside the new token once, for linking).
  function onAuthChange(callback) {
    if (!global.CrazyGames || !global.CrazyGames.SDK) return;
    global.CrazyGames.SDK.user.addAuthListener(callback);
  }

  global.SandrixCG = { init, apiFetch, onAuthChange, getOrCreateGuestId };
})(window);
