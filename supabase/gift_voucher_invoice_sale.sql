-- Sell a gift card on an invoice: the card works straight away and the client
-- pays the invoice later.
--
-- These invoices are flagged is_gift_card. They count towards what a client
-- owes but not towards sales, because the sale is counted when the card is
-- redeemed against a normal invoice.

alter table public.invoices add column is_gift_card boolean not null default false;
alter table public.gift_vouchers add column sale_invoice_id uuid unique references public.invoices(id);

create function public.sell_voucher_on_invoice(
  p_voucher uuid, p_client uuid, p_amount numeric, p_issue date, p_due date, p_rate numeric, p_recipient text)
returns uuid language plpgsql set search_path to 'public' as $$
declare
  v      public.gift_vouchers;
  cl     text;
  inv_id uuid;
begin
  if not public.hg_is_staff() then raise exception 'Not allowed'; end if;
  select * into v from public.gift_vouchers where id = p_voucher for update;
  if not found then raise exception 'Voucher not found'; end if;
  if v.status <> 'unsold' then raise exception 'Voucher % has already been sold or is void', v.code; end if;
  if v.expires_on < current_date then raise exception 'Voucher % expired on %', v.code, v.expires_on; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'Enter an amount above zero'; end if;
  if coalesce(p_rate, 0) <= 0 then raise exception 'No exchange rate for %', v.currency; end if;
  select name into cl from public.clients where id = p_client;
  if not found then raise exception 'Client not found'; end if;

  insert into public.invoices (invoice_number, client_id, status, currency, exchange_rate, keep_currency, base_currency,
      subtotal, total, total_ngn, amount_paid, balance_due, issue_date, due_date, bank_account_id, is_gift_card, created_by)
    values (public.next_invoice_number(), p_client, 'sent', v.currency,
      case when v.currency = 'NGN' then 1 end, v.currency <> 'NGN', 'NGN',
      p_amount, p_amount, p_amount * p_rate, 0, p_amount, coalesce(p_issue, current_date), p_due,
      (select id from public.bank_accounts where currency = v.currency order by is_default desc nulls last, account_name limit 1),
      true, auth.uid())
    returning id into inv_id;
  insert into public.invoice_items (invoice_id, item_type, title, unit_price, quantity, line_total)
    values (inv_id, 'other', 'Gift card ' || v.code, p_amount, 1, p_amount);
  update public.gift_vouchers set status = 'sold', sold_to_client_id = p_client, sold_to_name = cl,
      sold_on = coalesce(p_issue, current_date), sold_amount = p_amount, sold_method = null, sold_reference = null,
      sold_by = auth.uid(), sale_invoice_id = inv_id, recipient_name = nullif(trim(p_recipient), '')
    where id = v.id;
  return inv_id;
end;
$$;

-- Puts a card back to unsold. If it was sold on an invoice, that is cancelled.
create function public.undo_voucher_sale(p_voucher uuid)
returns void language plpgsql set search_path to 'public' as $$
declare v public.gift_vouchers;
begin
  if not public.hg_is_staff() then raise exception 'Not allowed'; end if;
  select * into v from public.gift_vouchers where id = p_voucher for update;
  if not found or v.status <> 'sold' then raise exception 'This voucher is not sold'; end if;
  if exists (select 1 from public.payments where invoice_id = v.sale_invoice_id) then
    raise exception 'The client has paid towards the invoice for %. Delete those payments first.', v.code;
  end if;
  update public.gift_vouchers set status = 'unsold', sold_to_client_id = null, sold_to_name = null, sold_on = null,
      sold_amount = null, sold_method = null, sold_reference = null, sold_by = null, sale_invoice_id = null
    where id = v.id;
  update public.invoices set status = 'cancelled', updated_at = now() where id = v.sale_invoice_id;
end;
$$;
revoke all on function public.sell_voucher_on_invoice(uuid, uuid, numeric, date, date, numeric, text) from public, anon;
revoke all on function public.undo_voucher_sale(uuid) from public, anon;
grant execute on function public.sell_voucher_on_invoice(uuid, uuid, numeric, date, date, numeric, text) to authenticated;
grant execute on function public.undo_voucher_sale(uuid) to authenticated;

create function public.gift_voucher_keep_invoice()
returns trigger language plpgsql set search_path to 'public' as $$
declare c text;
begin
  select code into c from public.gift_vouchers where sale_invoice_id = old.id;
  if found then raise exception 'This invoice is for gift card %. Undo the sale on the gift card first.', c; end if;
  return old;
end;
$$;
create trigger gift_voucher_keep_invoice before delete on public.invoices
  for each row when (old.is_gift_card) execute function public.gift_voucher_keep_invoice();

-- As before, plus: a card can't pay for a gift card, and can't be used once
-- the invoice it was sold on is cancelled.
create or replace function public.gift_voucher_check_payment()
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
  if exists (select 1 from public.invoices where id = v.sale_invoice_id and status = 'cancelled') then
    raise exception 'The invoice for voucher % was cancelled', v.code;
  end if;
  if v.expires_on < current_date then raise exception 'Voucher % expired on %', v.code, v.expires_on; end if;
  if new.currency <> v.currency then raise exception 'Voucher % is in %', v.code, v.currency; end if;
  if new.amount <= 0 then raise exception 'Enter an amount above zero'; end if;

  select coalesce(sum(amount), 0) into used from public.payments where voucher_id = v.id;
  if new.amount > v.amount - used then
    raise exception 'Voucher % only has % % left', v.code, v.currency, v.amount - used;
  end if;

  select * into inv from public.invoices where id = new.invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.is_gift_card then raise exception 'A gift card can''t be used to pay for a gift card'; end if;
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
