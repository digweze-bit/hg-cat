-- Client credit: money received over an invoice's total, held for later purchases.
--
-- Nothing is counted twice, because credit moves through the payments table:
--   1. The client's payment stays on the invoice exactly as received (50,000).
--   2. Holding the extra as credit adds a minus payment to that invoice
--      (-30,000, method 'credit'), so it shows paid 20,000 of 20,000.
--   3. Using the credit adds a normal payment (method 'credit') to the new invoice.
-- What is left is never stored: it is amount - sum(payments that used it), so
-- deleting the payment or the invoice it paid puts the value back.
-- Deleting the minus payment undoes the credit, as long as none of it is used.

create table public.client_credits (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null references public.clients(id),
  amount            numeric(18,2) not null check (amount > 0),
  currency          text not null,
  source_invoice_id uuid not null references public.invoices(id),
  received_on       date not null default current_date,
  created_by        uuid references auth.users(id),
  created_at        timestamptz not null default now()
);
create index client_credits_client_idx on public.client_credits(client_id);
create index client_credits_source_idx on public.client_credits(source_invoice_id);

-- Read only for staff: rows are made and removed by the functions below
alter table public.client_credits enable row level security;
create policy "Staff read client credits" on public.client_credits
  for select to authenticated using (public.hg_is_staff());
revoke all on public.client_credits from anon, authenticated;
grant select on public.client_credits to authenticated;

alter table public.payments add column credit_id uuid references public.client_credits(id);
create index payments_credit_idx on public.payments(credit_id) where credit_id is not null;
alter table public.payments drop constraint payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('cash','transfer','card','cheque','crypto','other','voucher','credit'));
alter table public.payments add constraint payments_credit_method_check
  check ((coalesce(method,'') = 'credit') = (credit_id is not null));

-- Every use of credit goes through this check, whichever screen it came from.
create function public.client_credit_check_payment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  c      public.client_credits;
  inv    public.invoices;
  used   numeric(18,2);
  counts numeric;
  other  text;
begin
  -- The credit was worked out from this invoice's payments, so they are fixed
  -- until the credit is undone.
  if tg_op <> 'INSERT' and old.amount >= 0
     and (tg_op = 'DELETE'
          or (new.invoice_id, new.amount, new.currency) is distinct from (old.invoice_id, old.amount, old.currency)
          or (new.amount_ngn is distinct from old.amount_ngn
              and new.currency <> (select currency from public.invoices where id = new.invoice_id)))
     and exists (select 1 from public.client_credits where source_invoice_id = old.invoice_id) then
    raise exception 'Part of what was paid on this invoice is held as client credit. Undo the credit first, by deleting its line in the payment history.';
  end if;

  if tg_op = 'DELETE' then
    if old.credit_id is not null and old.amount < 0 then
      perform 1 from public.client_credits where id = old.credit_id for update;
      select string_agg(distinct i.invoice_number, ', ') into other
        from public.payments p join public.invoices i on i.id = p.invoice_id
        where p.credit_id = old.credit_id and p.amount > 0;
      if other is not null then
        raise exception 'This credit has been used on %. Remove it there first.', other;
      end if;
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if (old.credit_id is not null or new.credit_id is not null)
       and (new.credit_id, new.invoice_id, new.amount, new.currency, new.amount_ngn)
           is distinct from (old.credit_id, old.invoice_id, old.amount, old.currency, old.amount_ngn) then
      raise exception 'A credit payment can''t be changed. Delete it and apply the credit again.';
    end if;
    return new;
  end if;

  if new.credit_id is null then return new; end if;

  -- Row locks stop two people spending the same credit at once
  select * into c from public.client_credits where id = new.credit_id for update;
  if not found then raise exception 'Credit not found'; end if;
  if new.currency <> c.currency then raise exception 'This credit is in %', c.currency; end if;

  if new.amount < 0 then  -- the line that moves the extra off the overpaid invoice
    if new.invoice_id <> c.source_invoice_id or new.amount <> -c.amount
       or exists (select 1 from public.payments where credit_id = c.id) then
      raise exception 'Enter an amount above zero';
    end if;
    return new;
  end if;

  if new.amount = 0 then raise exception 'Enter an amount above zero'; end if;
  select coalesce(sum(amount), 0) into used from public.payments where credit_id = c.id and amount > 0;
  if new.amount > c.amount - used then
    raise exception 'Only % % of this credit is left', c.currency, c.amount - used;
  end if;

  select * into inv from public.invoices where id = new.invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.client_id is distinct from c.client_id then raise exception 'This credit belongs to another client'; end if;
  if inv.status = 'cancelled' then raise exception 'Invoice % is cancelled', inv.invoice_number; end if;

  -- Same conversion as update_invoice_on_payment(), limited to the two cases
  -- where the invoice is sure to have a usable rate
  if inv.currency = c.currency then counts := new.amount;
  elsif inv.currency = 'NGN' then counts := new.amount_ngn;
  else raise exception 'Credit in % can''t be used on an invoice in %', c.currency, inv.currency;
  end if;

  -- update_invoice_on_payment() totals the payment records, so a paid amount
  -- with no records behind it (from Tessera) would be lost
  perform public.client_credit_require_itemised(inv);
  if counts > inv.total - inv.amount_paid + 0.01 then
    raise exception 'Invoice % only has % % outstanding', inv.invoice_number, inv.currency, inv.total - inv.amount_paid;
  end if;
  return new;
end;
$$;

-- Refuses an invoice whose paid amount isn't fully backed by payment records
create function public.client_credit_require_itemised(inv public.invoices)
returns void language plpgsql security definer set search_path to 'public' as $$
declare recorded numeric(18,2);
begin
  select coalesce(sum(case
      when p.currency = inv.currency then p.amount
      when inv.currency = 'NGN' then p.amount_ngn
      else p.amount_ngn / nullif(coalesce(inv.exchange_rate, 1), 0) end), 0)
    into recorded from public.payments p where p.invoice_id = inv.id;
  if abs(recorded - coalesce(inv.amount_paid, 0)) > 0.01 then
    raise exception 'Invoice % has earlier payments with no record behind them (% % paid, % % recorded). Those payments need recording first.',
      inv.invoice_number, inv.currency, inv.amount_paid, inv.currency, recorded;
  end if;
end;
$$;
revoke all on function public.client_credit_require_itemised(public.invoices) from public, anon, authenticated;

create trigger client_credit_check_payment before insert or update or delete on public.payments
  for each row execute function public.client_credit_check_payment();

-- Deleting the minus payment removes the credit it created
create function public.client_credit_undone()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  delete from public.client_credits where id = old.credit_id;
  return null;
end;
$$;
create trigger client_credit_undone after delete on public.payments
  for each row when (old.credit_id is not null and old.amount < 0)
  execute function public.client_credit_undone();

-- Invoices that created or used credit keep their client and currency. One that
-- used credit can't be cancelled, which would strand the client's money on it.
create function public.client_credit_guard_invoice()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.client_credits where source_invoice_id = old.id) then
      raise exception 'The overpayment on % is held as client credit. Undo the credit first.', old.invoice_number;
    end if;
    return old;
  end if;
  if (new.client_id, new.currency) is distinct from (old.client_id, old.currency)
     and exists (select 1 from public.payments where invoice_id = old.id and credit_id is not null) then
    raise exception 'Invoice % has client credit on it, so its client and currency can''t change', old.invoice_number;
  end if;
  if new.status = 'cancelled' and old.status <> 'cancelled'
     and exists (select 1 from public.payments where invoice_id = old.id and credit_id is not null and amount > 0) then
    raise exception 'Invoice % was paid with client credit. Delete that payment first, so the client gets the credit back.', old.invoice_number;
  end if;
  return new;
end;
$$;
create trigger client_credit_guard_invoice before delete or update of status, client_id, currency on public.invoices
  for each row execute function public.client_credit_guard_invoice();

-- Holds whatever an invoice has been overpaid by as credit for its client
create function public.hold_overpayment_as_credit(p_invoice uuid)
returns public.client_credits language plpgsql security definer set search_path to 'public' as $$
declare
  inv  public.invoices;
  c    public.client_credits;
  over numeric(18,2);
  rate numeric;
begin
  if not public.hg_is_staff() then raise exception 'Not allowed'; end if;
  select * into inv from public.invoices where id = p_invoice for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.client_id is null then raise exception 'Invoice % has no client', inv.invoice_number; end if;
  if inv.status in ('draft', 'cancelled') then raise exception 'Invoice % is %', inv.invoice_number, inv.status; end if;
  perform public.client_credit_require_itemised(inv);
  over := inv.amount_paid - inv.total;
  if over < 0.01 then raise exception 'Invoice % is not overpaid', inv.invoice_number; end if;

  insert into public.client_credits (client_id, amount, currency, source_invoice_id, received_on, created_by)
    values (inv.client_id, over, inv.currency, inv.id,
      coalesce((select max(paid_at) from public.payments where invoice_id = inv.id and amount > 0), current_date), auth.uid())
    returning * into c;

  -- Naira value at the rate the money came in at
  select amount_ngn / nullif(amount, 0) into rate from public.payments
    where invoice_id = inv.id and currency = inv.currency and amount > 0 order by paid_at desc, created_at desc limit 1;
  rate := coalesce(rate, case when inv.currency = 'NGN' then 1 end, inv.exchange_rate,
    (select e.rate from public.exchange_rates e where e.base = 'NGN' and e.currency = inv.currency), 1);

  insert into public.payments (invoice_id, amount, currency, exchange_rate, amount_ngn, method, paid_at, recorded_by, credit_id)
    values (inv.id, -over, inv.currency, rate, round(-over * rate, 2), 'credit', c.received_on, auth.uid(), c.id);
  return c;
end;
$$;
revoke all on function public.hold_overpayment_as_credit(uuid) from public, anon;
grant execute on function public.hold_overpayment_as_credit(uuid) to authenticated;
