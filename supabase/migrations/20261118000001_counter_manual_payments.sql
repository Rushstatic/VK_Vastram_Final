-- Counter sales: cash / UPI scanner payments recorded by staff, exhibition sales and past-sale entries.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS counter_payment_method TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS counter_payment_reference TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS exhibition_name TEXT;
CREATE INDEX IF NOT EXISTS orders_exhibition_idx ON public.orders (exhibition_name, created_at DESC);
