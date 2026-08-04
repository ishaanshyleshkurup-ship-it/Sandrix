const { createClient } = require('@supabase/supabase-js');

// Service-role key bypasses Row Level Security — this file must NEVER be
// imported by any client-facing bundle, and the key must never leave the
// server. It lives only in your .env / hosting provider's secret store.
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.warn('[supabaseAdmin] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — DB calls will fail.');
}

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

module.exports = { supabaseAdmin };
