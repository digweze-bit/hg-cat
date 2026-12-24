-- Gift vouchers.
--
-- Lifecycle: unsold -> sold -> redeemed against one or more invoices.
-- Selling a voucher raises no invoice; the money taken is recorded on the
-- voucher itself. Redeeming it adds a payment (method 'voucher') to an invoice.
-- The remaining balance is never stored: it is amount - sum(payments), so
-- deleting the payment or the invoice puts the value back on the voucher.

create table public.gift_vouchers (
  id                 uuid primary key default gen_random_uuid(),
  code               text not null unique,
  amount             numeric(18,2) not null check (amount > 0),
  currency           text not null default 'NGN',
  status             text not null default 'unsold' check (status in ('unsold','sold','void')),
  expires_on         date,
  recipient_name     text,
  message            text,  -- unused: the card design carries no message
  notes              text,
  sold_to_client_id  uuid references public.clients(id) on delete set null,
  sold_to_name       text,
  sold_on            date,
  sold_amount        numeric(18,2) check (sold_amount >= 0),
  sold_method        text check (sold_method in ('cash','transfer','card','cheque','crypto','other')),
  sold_reference     text,
  sold_by            uuid references auth.users(id),
  created_by         uuid references auth.users(id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (status <> 'sold' or (sold_on is not null and sold_amount is not null))
);
create index gift_vouchers_client_idx on public.gift_vouchers(sold_to_client_id);

alter table public.gift_vouchers enable row level security;
create policy "Staff manage gift vouchers" on public.gift_vouchers
  for all to authenticated using (public.hg_is_staff()) with check (public.hg_is_staff());
revoke all on public.gift_vouchers from anon;

-- A voucher that has been used can't be deleted (no "on delete" on purpose).
alter table public.payments add column voucher_id uuid references public.gift_vouchers(id);
create index payments_voucher_idx on public.payments(voucher_id) where voucher_id is not null;

alter table public.payments drop constraint payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('cash','transfer','card','cheque','crypto','other','voucher'));
alter table public.payments add constraint payments_voucher_method_check
  check ((coalesce(method,'') = 'voucher') = (voucher_id is not null));

-- Every redemption goes through this check, whichever screen it came from.
create function public.gift_voucher_check_payment()
returns trigger language plpgsql set search_path to 'public' as $$
declare
  v    public.gift_vouchers;
  inv  public.invoices;
  used numeric(18,2);
begin
  if tg_op = 'UPDATE' then
    if (old.voucher_id is not null or new.voucher_id is not null)
       and (new.voucher_id, new.invoice_id, new.amount, new.currency)
           is distinct from (old.voucher_id, old.invoice_id, old.amount, old.currency) then
      raise exception 'A voucher payment can''t be changed. Delete it and redeem the voucher again.';
    end if;
    return new;
  end if;
  if new.voucher_id is null then return new; end if;

  -- Row locks stop two people spending the same balance at once
  select * into v from public.gift_vouchers where id = new.voucher_id for update;
  if not found then raise exception 'Voucher not found'; end if;
  if v.status <> 'sold' then raise exception 'Voucher % has not been sold or is void', v.code; end if;
  if v.expires_on < current_date then raise exception 'Voucher % expired on %', v.code, v.expires_on; end if;
  if new.currency <> v.currency then raise exception 'Voucher % is in %', v.code, v.currency; end if;
  if new.amount <= 0 then raise exception 'Enter an amount above zero'; end if;

  select coalesce(sum(amount), 0) into used from public.payments where voucher_id = v.id;
  if new.amount > v.amount - used then
    raise exception 'Voucher % only has % % left', v.code, v.currency, v.amount - used;
  end if;

  select * into inv from public.invoices where id = new.invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status = 'cancelled' then raise exception 'Invoice % is cancelled', inv.invoice_number; end if;
  if inv.currency <> v.currency then
    raise exception 'Invoice % is in % but the voucher is in %', inv.invoice_number, inv.currency, v.currency;
  end if;
  if new.amount > inv.balance_due then
    raise exception 'Invoice % only has % % outstanding', inv.invoice_number, inv.currency, inv.balance_due;
  end if;
  return new;
end;
$$;
create trigger gift_voucher_check_payment before insert or update on public.payments
  for each row execute function public.gift_voucher_check_payment();

-- update_invoice_on_payment() reads NEW, which is null on delete, so removing a
-- payment doesn't touch the invoice. For voucher payments that would hand the
-- value back while the invoice still showed as paid, so recalculate here.
create function public.gift_voucher_payment_removed()
returns trigger language plpgsql set search_path to 'public' as $$
declare
  inv  public.invoices;
  paid numeric(18,2);
begin
  select * into inv from public.invoices where id = old.invoice_id;
  if not found then return null; end if;
  select coalesce(sum(case
      when currency = inv.currency then amount
      when inv.currency = 'NGN' then amount_ngn
      else amount_ngn / nullif(coalesce(inv.exchange_rate, 1), 0) end), 0)
    into paid from public.payments where invoice_id = inv.id;
  update public.invoices set
    amount_paid = paid,
    balance_due = inv.total - paid,
    status = case when inv.status = 'cancelled' then 'cancelled'
                  when paid >= inv.total then 'paid'
                  when paid > 0 then 'partial' else 'sent' end,
    updated_at = now()
  where id = inv.id;
  return null;
end;
$$;
create trigger gift_voucher_payment_removed after delete on public.payments
  for each row when (old.voucher_id is not null)
  execute function public.gift_voucher_payment_removed();

-- The value is fixed once sold; the sale is fixed once any of it is used.
create function public.gift_voucher_guard()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if old.status <> 'unsold' and (new.amount, new.currency) is distinct from (old.amount, old.currency) then
    raise exception 'The value of a voucher can''t change after it is sold';
  end if;
  if new.status <> old.status and exists (select 1 from public.payments where voucher_id = old.id) then
    raise exception 'Voucher % has been redeemed. Undo the redemption first.', old.code;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger gift_voucher_guard before update on public.gift_vouchers
  for each row execute function public.gift_voucher_guard();
