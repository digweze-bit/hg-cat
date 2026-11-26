-- ── STAFF SIGN-UP → ADMIN APPROVAL ──────────────────────────
-- New staff request access at /admin/login ("Request access"). The
-- handle_new_user trigger already creates their profiles row as 'staff' and
-- unapproved, but nothing told an admin about it. This adds:
--
--   1. profiles.declined, so an admin can turn a request down and have it
--      leave the pending queue (the row stays, so the person can't simply
--      sign up again into a clean pending state).
--   2. staff_signup_notify(), which posts the request to the shop-notify
--      edge function (email to NOTIFY_TO + WhatsApp to the managers).
--
-- Reuses the shop_webhook_secret vault secret and the shop_settings.site_url
-- already used by public.shop_notify().

alter table public.profiles
  add column if not exists declined boolean not null default false;

-- Only an admin may change role, approval, decline or email. (Adds
-- 'declined' to the list guarded in profiles_lockdown.sql.)
create or replace function public.profiles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- auth.uid() is null for the service role / SQL editor: allow.
  if auth.uid() is null or public.profiles_is_admin() then
    return new;
  end if;
  if new.role is distinct from old.role
     or new.approved is distinct from old.approved
     or new.declined is distinct from old.declined
     or new.email is distinct from old.email
     or new.id is distinct from old.id then
    raise exception 'Only an admin can change role, approval or email';
  end if;
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- Tells the gallery that someone has asked for staff access.
create or replace function public.staff_signup_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  secret text;
  v_site text;
begin
  -- The owner account is approved on creation; nobody needs telling.
  if new.approved then return new; end if;

  select decrypted_secret into secret from vault.decrypted_secrets
   where name = 'shop_webhook_secret';
  if secret is null then return new; end if;

  select site_url into v_site from public.shop_settings limit 1;

  perform net.http_post(
    url := 'https://gmukkxnxyvmywgrbkwnr.supabase.co/functions/v1/shop-notify',
    headers := jsonb_build_object('Content-Type','application/json','x-webhook-secret', secret),
    body := jsonb_build_object(
      'event', 'staff_signup_requested',
      'site_url', v_site,
      'staff', jsonb_build_object(
        'id', new.id,
        'email', new.email,
        'full_name', nullif(new.full_name, ''),
        'created_at', new.created_at
      )
    ),
    timeout_milliseconds := 8000
  );
  return new;
exception when others then
  -- A failed notification must never stop someone signing up.
  raise warning 'staff_signup_notify failed: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists staff_signup_notify on public.profiles;
create trigger staff_signup_notify after insert on public.profiles
  for each row execute function public.staff_signup_notify();
