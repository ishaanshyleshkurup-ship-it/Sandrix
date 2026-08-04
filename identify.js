const { verifyCrazyGamesToken } = require('../lib/crazyGamesAuth');
const { supabaseAdmin } = require('../lib/supabaseAdmin');

/**
 * Resolves the requesting player from either:
 *   - Authorization: Bearer <crazyGamesJWT>   (logged-in CrazyGames user)
 *   - X-Guest-Id: <client-generated uuid>     (guest, no CG account)
 * and attaches req.player = { id, cash, diamonds, username, isGuest }.
 *
 * Find-or-create: first request for a given identity creates the user +
 * wallet row automatically (wallet defaults are set in schema.sql).
 */
async function identify(req, res, next) {
  try {
    const authHeader = req.headers['authorization'];
    const guestId = req.headers['x-guest-id'];

    let crazyUser = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      try {
        crazyUser = await verifyCrazyGamesToken(token);
      } catch (e) {
        return res.status(401).json({ error: 'invalid_crazygames_token' });
      }
    }

    if (!crazyUser && !guestId) {
      return res.status(400).json({ error: 'missing_identity', message: 'Send either an Authorization Bearer token or X-Guest-Id header.' });
    }

    let userRow;

    if (crazyUser) {
      // Logged-in CrazyGames player — find by crazy_games_id, or create.
      const { data: existing } = await supabaseAdmin
        .from('users').select('*').eq('crazy_games_id', crazyUser.userId).maybeSingle();

      if (existing) {
        userRow = existing;
        await supabaseAdmin.from('users').update({
          username: crazyUser.username || existing.username,
          avatar_url: crazyUser.profilePictureUrl || existing.avatar_url,
          last_seen_at: new Date().toISOString(),
        }).eq('id', existing.id);
      } else if (guestId) {
        // First time this CrazyGames account is seen, but a guest session
        // was passed too — link/upgrade the guest record instead of
        // creating a duplicate (see CrazyGames account-linking guidance).
        const { data: guestRow } = await supabaseAdmin
          .from('users').select('*').eq('guest_id', guestId).maybeSingle();
        if (guestRow) {
          const { data: updated } = await supabaseAdmin.from('users').update({
            crazy_games_id: crazyUser.userId,
            username: crazyUser.username || guestRow.username,
            avatar_url: crazyUser.profilePictureUrl || guestRow.avatar_url,
            last_seen_at: new Date().toISOString(),
          }).eq('id', guestRow.id).select().single();
          userRow = updated;
        }
      }

      if (!userRow) {
        const { data: created, error } = await supabaseAdmin.from('users').insert({
          crazy_games_id: crazyUser.userId,
          username: crazyUser.username || 'Trader',
          avatar_url: crazyUser.profilePictureUrl || null,
        }).select().single();
        if (error) throw error;
        userRow = created;
        await supabaseAdmin.from('wallets').insert({ user_id: created.id });
      }
    } else {
      // Guest — find by guest_id, or create.
      const { data: existing } = await supabaseAdmin
        .from('users').select('*').eq('guest_id', guestId).maybeSingle();

      if (existing) {
        userRow = existing;
        await supabaseAdmin.from('users').update({ last_seen_at: new Date().toISOString() }).eq('id', existing.id);
      } else {
        const { data: created, error } = await supabaseAdmin.from('users').insert({
          guest_id: guestId,
          username: 'Guest_' + guestId.slice(0, 5),
        }).select().single();
        if (error) throw error;
        userRow = created;
        await supabaseAdmin.from('wallets').insert({ user_id: created.id });
      }
    }

    const { data: wallet } = await supabaseAdmin
      .from('wallets').select('cash, diamonds').eq('user_id', userRow.id).single();

    req.player = {
      id: userRow.id,
      username: userRow.username,
      avatarUrl: userRow.avatar_url,
      isGuest: !userRow.crazy_games_id,
      cash: wallet ? wallet.cash : 0,
      diamonds: wallet ? wallet.diamonds : 0,
    };
    next();
  } catch (err) {
    console.error('[identify] error', err);
    res.status(500).json({ error: 'identify_failed' });
  }
}

module.exports = { identify };
