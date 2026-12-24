-- Exhibition/counter billing: authoritative per-order discount + hosted Razorpay links.
-- Counter orders still use the same order, order_items, payments and inventory RPC lifecycle
-- as storefront orders. This wrapper delegates creation/reservation to the existing RPC, then
-- allocates the staff discount across line snapshots and updates tax/payment totals atomically.

BEGIN;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS counter_payment_link_id TEXT,
  ADD COLUMN IF NOT EXISTS counter_payment_link_url TEXT,
  ADD COLUMN IF NOT EXISTS counter_discount_type TEXT,
  ADD COLUMN IF NOT EXISTS counter_discount_value NUMERIC(10,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND conname = 'orders_counter_discount_type_check'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_counter_discount_type_check
      CHECK (counter_discount_type IS NULL OR counter_discount_type IN ('amount', 'percentage'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_counter_payment_link_id_unique
  ON public.orders(counter_payment_link_id)
  WHERE counter_payment_link_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_counter_order_with_inventory_reservation(
  p_order JSONB,
  p_items JSONB,
  p_reservation_minutes INT DEFAULT 30,
  p_discount_type TEXT DEFAULT 'amount',
  p_discount_value NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_created JSONB;
  v_order_id UUID;
  v_order_number TEXT;
  v_subtotal NUMERIC(10,2);
  v_shipping NUMERIC(10,2);
  v_discount NUMERIC(10,2) := 0;
  v_goods_total NUMERIC(10,2) := 0;
  v_tax_total NUMERIC(10,2) := 0;
  v_line RECORD;
  v_line_count INTEGER := 0;
  v_line_index INTEGER := 0;
  v_line_original NUMERIC(10,2);
  v_line_final NUMERIC(10,2);
  v_line_discount NUMERIC(10,2);
  v_allocated_total NUMERIC(10,2) := 0;
  v_remaining_cents INTEGER := 0;
  v_tax_rate NUMERIC(5,2);
  v_line_tax NUMERIC(10,2);
  v_taxable_line NUMERIC(10,2);
  v_metadata JSONB;
BEGIN
  IF COALESCE(p_discount_type, 'amount') NOT IN ('amount', 'percentage') THEN
    RAISE EXCEPTION 'Invalid counter discount type' USING ERRCODE = '22023';
  END IF;
  IF p_discount_value IS NULL OR p_discount_value < 0 OR p_discount_value::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
    RAISE EXCEPTION 'Counter discount must be a non-negative number' USING ERRCODE = '22023';
  END IF;
  IF p_discount_type = 'percentage' AND p_discount_value > 100 THEN
    RAISE EXCEPTION 'Percentage discount cannot exceed 100' USING ERRCODE = '22023';
  END IF;

  -- Reuse the same authoritative product pricing, stock lock, reservation, GST snapshot,
  -- order item insertion and initial payment record used by the online storefront.
  v_created := public.create_order_with_inventory_reservation(
    COALESCE(p_order, '{}'::JSONB) || jsonb_build_object('coupon_code', NULL),
    p_items,
    'online',
    COALESCE(p_reservation_minutes, 30)
  );
  IF COALESCE((v_created->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Counter order creation failed' USING ERRCODE = 'P0001';
  END IF;
  v_order_id := (v_created->>'order_id')::UUID;

  SELECT order_number, subtotal, shipping_amount
    INTO v_order_number, v_subtotal, v_shipping
    FROM public.orders
   WHERE id = v_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Counter order was not found after creation' USING ERRCODE = 'P0002';
  END IF;

  IF p_discount_type = 'percentage' THEN
    v_discount := ROUND(v_subtotal * p_discount_value / 100, 2);
  ELSE
    v_discount := ROUND(LEAST(v_subtotal, p_discount_value), 2);
  END IF;
  v_discount := GREATEST(0, LEAST(v_subtotal, v_discount));
  v_goods_total := ROUND(GREATEST(0, v_subtotal - v_discount), 2);

  SELECT COUNT(*) INTO v_line_count
    FROM public.order_items
   WHERE order_id = v_order_id;

  -- Use a largest-remainder allocation in whole paise. This guarantees that all line
  -- totals add up exactly to the discounted bill even when many small lines are present.
  IF v_subtotal > 0 THEN
    SELECT COALESCE(SUM(TRUNC(total_amount * v_goods_total / v_subtotal, 2)), 0)
      INTO v_allocated_total
      FROM public.order_items
     WHERE order_id = v_order_id;
    v_remaining_cents := GREATEST(0, ROUND((v_goods_total - v_allocated_total) * 100)::INTEGER);
  END IF;

  -- Keep price_snapshot at the original catalog/MRP price. The actual line total and GST
  -- component snapshots carry the proportional discount, so invoices and Excel stay aligned.
  FOR v_line IN
    SELECT id, total_amount, quantity, product_metadata_snapshot
      FROM public.order_items
     WHERE order_id = v_order_id
     ORDER BY CASE WHEN v_subtotal > 0
       THEN (total_amount * v_goods_total / v_subtotal) - TRUNC(total_amount * v_goods_total / v_subtotal, 2)
       ELSE 0 END DESC,
       total_amount DESC, created_at, id
  LOOP
    v_line_index := v_line_index + 1;
    v_line_original := ROUND(COALESCE(v_line.total_amount, 0), 2);
    IF v_subtotal <= 0 THEN
      v_line_final := 0;
    ELSE
      v_line_final := TRUNC(v_line_original * v_goods_total / v_subtotal, 2);
      IF v_line_index <= v_remaining_cents THEN
        v_line_final := v_line_final + 0.01;
      END IF;
    END IF;
    v_line_final := GREATEST(0, v_line_final);
    v_line_discount := ROUND(v_line_original - v_line_final, 2);

    v_metadata := COALESCE(v_line.product_metadata_snapshot, '{}'::JSONB);
    v_tax_rate := NULLIF(v_metadata->>'gstRateSnapshot', '')::NUMERIC;
    v_line_tax := CASE
      WHEN COALESCE(v_tax_rate, 0) > 0
        THEN ROUND(v_line_final - (v_line_final / (1 + v_tax_rate / 100)), 2)
      ELSE 0
    END;
    v_taxable_line := CASE
      WHEN v_tax_rate IS NULL THEN NULL
      ELSE ROUND(v_line_final - v_line_tax, 2)
    END;
    v_tax_total := v_tax_total + v_line_tax;

    v_metadata := v_metadata || jsonb_build_object(
      'gstAmountSnapshot', v_line_tax,
      'taxableAmountSnapshot', v_taxable_line,
      'lineDiscountAmount', v_line_discount,
      'lineFinalTotal', v_line_final,
      'lineFinalUnitPrice', CASE WHEN v_line.quantity > 0 THEN ROUND(v_line_final / v_line.quantity, 2) ELSE 0 END
    );
    UPDATE public.order_items
       SET total_amount = v_line_final,
           product_metadata_snapshot = v_metadata
     WHERE id = v_line.id;
  END LOOP;

  UPDATE public.orders
     SET discount_amount = v_discount,
         tax_amount = ROUND(v_tax_total, 2),
         total_amount = ROUND(v_goods_total + COALESCE(v_shipping, 0), 2),
         counter_discount_type = CASE WHEN v_discount > 0 THEN p_discount_type ELSE NULL END,
         counter_discount_value = CASE WHEN v_discount > 0 THEN ROUND(p_discount_value, 2) ELSE 0 END,
         updated_at = NOW()
   WHERE id = v_order_id;

  -- The first payment attempt was created by the shared order RPC at the undiscounted
  -- amount. Update it inside this same transaction before any provider link is generated.
  UPDATE public.payments
     SET amount = ROUND(v_goods_total + COALESCE(v_shipping, 0), 2),
         method = 'Razorpay Payment Link',
         updated_at = NOW()
   WHERE order_id = v_order_id
     AND provider = 'razorpay'
     AND status = 'pending';

  RETURN v_created || jsonb_build_object(
    'subtotal', v_subtotal,
    'discount_amount', v_discount,
    'tax_amount', ROUND(v_tax_total, 2),
    'total_amount', ROUND(v_goods_total + COALESCE(v_shipping, 0), 2)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_counter_order_with_inventory_reservation(JSONB, JSONB, INT, TEXT, NUMERIC)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_counter_order_with_inventory_reservation(JSONB, JSONB, INT, TEXT, NUMERIC)
  TO service_role;
ALTER FUNCTION public.create_counter_order_with_inventory_reservation(JSONB, JSONB, INT, TEXT, NUMERIC)
  SET search_path = pg_catalog, public, pg_temp;


-- Settle a staff-recorded Cash / UPI sale and the inventory movement atomically.
-- This prevents a paid order without a ledger row (or a deducted stock item with a pending payment).
CREATE OR REPLACE FUNCTION public.settle_counter_manual_sale(
  p_order_id UUID,
  p_payment_reference TEXT DEFAULT NULL,
  p_sales_channel TEXT DEFAULT 'counter',
  p_exhibition_name TEXT DEFAULT NULL,
  p_staff_id UUID DEFAULT NULL,
  p_sold_at TIMESTAMPTZ DEFAULT NULL,
  p_adjust_stock BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_payment RECORD;
  v_inventory JSONB;
  v_provider_payment_id TEXT;
BEGIN
  SELECT id, order_number, order_status, payment_status
    INTO v_order
    FROM public.orders
   WHERE id = p_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Counter order was not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_order.order_status::TEXT <> 'pending' OR v_order.payment_status::TEXT NOT IN ('pending', 'failed') THEN
    RAISE EXCEPTION 'Counter order is no longer awaiting manual settlement' USING ERRCODE = '55000';
  END IF;

  SELECT id INTO v_payment
    FROM public.payments
   WHERE order_id = p_order_id
     AND provider = 'razorpay'
     AND status::TEXT = 'pending'
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending payment record was not found for this counter order' USING ERRCODE = 'P0002';
  END IF;

  IF p_adjust_stock THEN
    v_inventory := public.confirm_inventory_sale_for_order(p_order_id);
  ELSE
    v_inventory := public.release_inventory_for_order(p_order_id, 'Past sale recorded: stock was already adjusted');
  END IF;
  IF COALESCE((v_inventory->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Counter inventory settlement failed: %', COALESCE(v_inventory->>'error', v_inventory->>'message', 'unknown error') USING ERRCODE = 'P0001';
  END IF;

  v_provider_payment_id := CASE
    WHEN NULLIF(BTRIM(COALESCE(p_payment_reference, '')), '') IS NOT NULL
      THEN 'manual:' || LEFT(BTRIM(p_payment_reference), 80)
    ELSE 'manual:' || v_order.order_number
  END;
  UPDATE public.payments
     SET provider = 'manual',
         provider_order_id = 'manual:' || v_order.order_number,
         provider_payment_id = v_provider_payment_id,
         status = 'captured',
         method = 'Cash / UPI',
         verified_at = COALESCE(p_sold_at, NOW()),
         updated_at = NOW()
   WHERE id = v_payment.id;

  UPDATE public.orders
     SET payment_status = 'captured',
         order_status = 'confirmed',
         sales_channel = CASE WHEN LOWER(COALESCE(p_sales_channel, 'counter')) = 'exhibition' THEN 'exhibition' ELSE 'counter' END,
         created_by_staff = p_staff_id,
         counter_payment_method = 'manual',
         counter_payment_reference = NULLIF(LEFT(BTRIM(COALESCE(p_payment_reference, '')), 80), ''),
         exhibition_name = NULLIF(LEFT(BTRIM(COALESCE(p_exhibition_name, '')), 80), ''),
         created_at = COALESCE(p_sold_at, created_at),
         updated_at = NOW()
   WHERE id = p_order_id;

  RETURN jsonb_build_object('success', TRUE, 'order_id', p_order_id, 'order_number', v_order.order_number);
END;
$$;

REVOKE ALL ON FUNCTION public.settle_counter_manual_sale(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_counter_manual_sale(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, BOOLEAN)
  TO service_role;
ALTER FUNCTION public.settle_counter_manual_sale(UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, BOOLEAN)
  SET search_path = pg_catalog, public, pg_temp;

COMMIT;
