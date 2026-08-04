-- =====================================================================
-- SANDRIX backend schema — Phase 1: Accounts + Wallets
-- Target: Supabase (Postgres). Run this in the Supabase SQL editor.
--
-- Identity model matches CrazyGames requirements:
--   - No email/password. Players are identified either by a CrazyGames
--     signed userId (from the SDK's getUserToken()) or, for guests, by
--     a client-generated guest_id that can later be linked.
-- =====================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- USERS
-- ---------------------------------------------------------------------
create table if not exists users (
  id             uuid primary key default gen_random_uuid(),
  crazy_games_id text unique,              -- populated once a real CG account is linked
  guest_id       text unique,              -- client-generated, used before linking
  username       text not null default 'Trader',
  avatar_url     text,
  avatar_cosmetic_id text,                 -- reserved for Phase 4 (cosmetics shop)
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  constraint users_identity_present check (crazy_games_id is not null or guest_id is not null)
);

create index if not exists idx_users_crazy_games_id on users (crazy_games_id);
create index if not exists idx_users_guest_id on users (guest_id);

-- ---------------------------------------------------------------------
-- WALLETS (cash = soft currency earned by playing, diamonds = premium)
-- ---------------------------------------------------------------------
create table if not exists wallets (
  user_id    uuid primary key references users(id) on delete cascade,
  cash       bigint not null default 100000 check (cash >= 0),
  diamonds   bigint not null default 50     check (diamonds >= 0),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- LEDGER — every currency change is recorded here. This is what lets
-- you audit disputes, detect cheating patterns, and reconstruct wallet
-- state if something ever goes wrong. Never mutate wallets directly
-- from application code — always go through adjust_wallet() below.
-- ---------------------------------------------------------------------
create table if not exists currency_transactions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references users(id) on delete cascade,
  currency    text not null check (currency in ('cash', 'diamonds')),
  delta       bigint not null,             -- positive = credit, negative = debit
  balance_after bigint not null,
  reason      text not null,               -- e.g. 'mission_reward:vol_trader', 'shop_purchase:cosmetic_042'
  created_at  timestamptz not null default now()
);

create index if not exists idx_txn_user on currency_transactions (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- ATOMIC WALLET ADJUSTMENT
-- Locks the wallet row, applies the delta, refuses to go negative on a
-- debit, and writes the ledger entry — all in one transaction. This is
-- the ONLY sanctioned way to change a balance.
-- ---------------------------------------------------------------------
create or replace function adjust_wallet(
  p_user_id  uuid,
  p_currency text,
  p_delta    bigint,
  p_reason   text
) returns table (cash bigint, diamonds bigint) as $$
declare
  v_new_cash bigint;
  v_new_diamonds bigint;
begin
  if p_currency not in ('cash', 'diamonds') then
    raise exception 'invalid currency %', p_currency;
  end if;

  perform 1 from wallets where user_id = p_user_id for update;
  if not found then
    insert into wallets (user_id) values (p_user_id);
  end if;

  if p_currency = 'cash' then
    update wallets set cash = cash + p_delta, updated_at = now()
      where user_id = p_user_id and cash + p_delta >= 0
      returning cash, diamonds into v_new_cash, v_new_diamonds;
  else
    update wallets set diamonds = diamonds + p_delta, updated_at = now()
      where user_id = p_user_id and diamonds + p_delta >= 0
      returning cash, diamonds into v_new_cash, v_new_diamonds;
  end if;

  if not found then
    raise exception 'insufficient_funds';
  end if;

  insert into currency_transactions (user_id, currency, delta, balance_after, reason)
    values (p_user_id, p_currency, p_delta,
            case when p_currency = 'cash' then v_new_cash else v_new_diamonds end,
            p_reason);

  return query select v_new_cash, v_new_diamonds;
end;
$$ language plpgsql;

-- ---------------------------------------------------------------------
-- Reserved for later phases (created now so migrations stay additive,
-- not used by any code yet):
--   player_progress   (user_id, level_id, stars, best_score)  -- Phase 3
--   cosmetics_catalog  / cosmetics_owned                       -- Phase 4
--   leagues / league_members / league_seasons                  -- Phase 4/5
-- ---------------------------------------------------------------------

-- Row Level Security: application talks to Postgres via the service-role
-- key from the backend only, so RLS stays locked down — no client ever
-- touches these tables directly.
alter table users enable row level security;
alter table wallets enable row level security;
alter table currency_transactions enable row level security;
-- No policies defined = no access except via service_role key (bypasses RLS),
-- which only your backend server holds.
