-- Deleting a payment now updates its invoice.
--
-- update_invoice_on_payment() only read NEW, which is null on delete, so the
-- invoice kept its old amount paid, balance and status. Inserts and updates
-- behave exactly as before. A cancelled invoice stays cancelled on delete.

create or replace function public.update_invoice_on_payment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  inv_id uuid := case when tg_op = 'DELETE' then old.invoice_id else new.invoice_id end;
  inv    public.invoices;
  paid   numeric(18,2);
begin
  select * into inv from public.invoices where id = inv_id;
  if not found then return null; end if;  -- the invoice itself is being deleted

  select coalesce(sum(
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

-- The voucher-only version of this fix is no longer needed
drop trigger gift_voucher_payment_removed on public.payments;
drop function public.gift_voucher_payment_removed();
