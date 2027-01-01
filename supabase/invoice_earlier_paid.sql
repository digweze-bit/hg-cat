-- Invoices moved over from Tessera carry a paid amount with no payment records
-- behind it. update_invoice_on_payment() only added up the records, so the
-- first new payment on one wiped what had been paid before.
--
-- That earlier amount now has its own column and always counts. New invoices
-- leave it at 0.

alter table public.invoices add column earlier_paid numeric(18,2) not null default 0;

update public.invoices i set earlier_paid = i.amount_paid
  where i.amount_paid <> 0
    and not exists (select 1 from public.payments p where p.invoice_id = i.id);

-- As before, plus earlier_paid
create or replace function public.update_invoice_on_payment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  inv_id uuid := case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  inv    public.invoices;
  paid   numeric(18,2);
begin
  select * into inv from public.invoices where id = inv_id;
  if not found then return null; end if;  -- the invoice itself is being deleted

  select inv.earlier_paid + coalesce(sum(
    case
      when p.currency = inv.currency then p.amount
      when inv.currency = 'NGN' then p.amount_ngn
      else p.amount_ngn / nullif(coalesce(inv.exchange_rate, 1), 0)
    end
  ), 0) into paid
  from public.payments p where p.invoice_id = inv_id;

  update public.invoices set
    amount_paid = paid,
    balance_due = inv.total - paid,
    status = case
      when tg_op = 'DELETE' and inv.status = 'cancelled' then 'cancelled'
      when paid >= inv.total then 'paid'
      when paid > 0 then 'partial'
      else 'sent'
    end,
    updated_at = now()
  where id = inv_id;
  return null;
end;
$$;

-- As before, plus earlier_paid, so credit works on these invoices too
create or replace function public.client_credit_require_itemised(inv public.invoices)
returns void language plpgsql security definer set search_path to 'public' as $$
declare recorded numeric(18,2);
begin
  select inv.earlier_paid + coalesce(sum(case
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
