-- Counter sales (billing counter in the admin): orders created by staff at the shop or exhibition.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS sales_channel TEXT NOT NULL DEFAULT 'web';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS created_by_staff UUID;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS counter_qr_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS counter_qr_image_url TEXT;
CREATE INDEX IF NOT EXISTS orders_sales_channel_idx ON public.orders (sales_channel, created_at DESC);
