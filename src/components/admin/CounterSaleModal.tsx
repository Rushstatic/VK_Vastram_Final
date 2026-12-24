import React, { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { buildWhatsAppLink } from '../../lib/reviewShare';

interface VariantRow { id: string; sku: string; variant_name: string; color: string | null; stock_quantity: number; reserved_quantity: number; is_active: boolean; price_override: number | null }
interface ProductRow { id: string; name: string; sku: string; price: number; product_variants: VariantRow[] }
interface CartLine { productId: string; name: string; variantId: string; label: string; price: number; quantity: number; max: number }
interface Result { orderNumber: string; subtotal: number; discount: number; total: number; qrImageUrl: string | null; billUrl: string; paymentUrl?: string | null; customerPhone: string; customerName: string; emailed?: boolean; customerEmail?: string | null; paid?: boolean; paymentMode?: string; stockAdjusted?: boolean }
type PaymentMode = 'manual' | 'razorpay_link';
type DiscountType = 'amount' | 'percentage';

const money = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Exhibition billing uses the same catalog/stock snapshots and order records as online sales. */
export const CounterSaleModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('razorpay_link');
  const [paymentReference, setPaymentReference] = useState('');
  const [discountType, setDiscountType] = useState<DiscountType>('amount');
  const [discountValue, setDiscountValue] = useState('');
  const [isPastSale, setIsPastSale] = useState(false);
  const [soldAt, setSoldAt] = useState('');
  const [adjustStock, setAdjustStock] = useState(false);
  const [exhibitionName, setExhibitionName] = useState('');
  const today = new Date().toISOString().slice(0, 10);

  useEffect(() => {
    supabase.from('products')
      .select('id,name,sku,price,product_variants(id,sku,variant_name,color,stock_quantity,reserved_quantity,is_active,price_override)')
      .eq('status', 'active')
      .limit(300)
      .then(({ data }) => setProducts((data as any) || []));
  }, []);

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)).slice(0, 12);
  }, [products, search]);

  const subtotal = cart.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const parsedDiscountValue = Math.max(0, Number(discountValue) || 0);
  const discount = Math.min(subtotal, Math.round((discountType === 'percentage' ? subtotal * Math.min(100, parsedDiscountValue) / 100 : parsedDiscountValue) * 100) / 100);
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);

  const addVariant = (product: ProductRow, variant: VariantRow) => {
    const available = variant.stock_quantity - variant.reserved_quantity;
    if (!variant.is_active || available <= 0) { setMessage(`${product.name} (${variant.color || variant.variant_name}) is out of stock.`); return; }
    setCart((current) => {
      const existing = current.find((l) => l.variantId === variant.id);
      if (existing) {
        if (existing.quantity >= available) { setMessage('No more stock for that item.'); return current; }
        return current.map((l) => (l.variantId === variant.id ? { ...l, quantity: l.quantity + 1 } : l));
      }
      return [...current, {
        productId: product.id, name: product.name, variantId: variant.id,
        label: variant.color || variant.variant_name, price: Number(variant.price_override ?? product.price), quantity: 1, max: available,
      }];
    });
    setMessage('');
  };

  const changeQty = (variantId: string, delta: number) => {
    setCart((current) => current
      .map((l) => (l.variantId === variantId ? { ...l, quantity: Math.min(l.max, Math.max(0, l.quantity + delta)) } : l))
      .filter((l) => l.quantity > 0));
  };

  const createBill = async () => {
    if (cart.length === 0) return setMessage('Add at least one product to the bill.');
    if (!customerName.trim()) return setMessage('Please enter the customer name.');
    if (customerPhone.replace(/\D/g, '').length < 10) return setMessage('Please enter the 10-digit WhatsApp number.');
    if (customerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) return setMessage('Please enter a valid email address.');
    if (discountType === 'percentage' && parsedDiscountValue > 100) return setMessage('Percentage discount cannot exceed 100%.');
    if (isPastSale && !soldAt) return setMessage('Please enter the date of the past sale.');
    if (isPastSale && !exhibitionName.trim()) return setMessage('Please enter the exhibition or event name for this past sale.');
    if (isPastSale && paymentMode !== 'manual') return setMessage('Past sales must be recorded as Cash / UPI. A new payment link cannot be created for an earlier sale.');
    if (paymentMode === 'razorpay_link' && total <= 0) return setMessage('This bill has no payable balance. Choose Cash / UPI to record the zero-balance sale.');

    setBusy(true);
    setMessage('');
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;
      const res = await fetch('/api/admin/counter-sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          customerName, customerPhone, customerEmail,
          paymentMode,
          paymentReference,
          exhibitionName,
          discountType,
          discountValue: parsedDiscountValue,
          soldAt: isPastSale && soldAt ? new Date(`${soldAt}T12:00:00`).toISOString() : undefined,
          adjustStock: isPastSale ? adjustStock : true,
          items: cart.map((l) => ({ product: { id: l.productId }, variantId: l.variantId, quantity: l.quantity })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const billUrl = String(data.billUrl || '').startsWith('http') ? data.billUrl : `${window.location.origin}${data.billUrl}`;
        setResult({ ...data, billUrl });
      } else {
        setMessage(data.error || 'Could not create the bill.');
      }
    } catch {
      setMessage('Could not reach the server. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  const whatsappLink = result
    ? buildWhatsAppLink([
        `Hi ${result.customerName}, thank you for shopping with VK VASTRAM.`,
        `Your bill ${result.orderNumber} total is ${money(result.total)}.`,
        `View bill: ${result.billUrl}`,
        result.paymentUrl ? `Pay securely with Razorpay: ${result.paymentUrl}` : 'Your Cash / UPI payment has been recorded.',
      ].join('\n'))
    : '';

  return (
    <div className="fixed inset-0 z-[130] bg-[#1C1917]/60 flex items-end sm:items-center justify-center p-0 sm:p-6" role="dialog" aria-modal="true" aria-label="Counter sale">
      <div className="w-full sm:max-w-4xl max-h-[92vh] overflow-y-auto bg-[#FAF8F5] rounded-t-2xl sm:rounded-2xl shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#1C1917]/10">
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] text-[#B88E3E]">Billing counter</p>
            <h2 className="font-serif text-xl">New bill</h2>
          </div>
          <button type="button" onClick={onClose} className="text-sm underline text-[#57534E] cursor-pointer">Close</button>
        </div>

        {result ? (
          <div className="p-6 text-center space-y-4">
            <p className="font-serif text-2xl">{result.paid ? 'Payment recorded' : 'Payment link ready'} · {result.orderNumber}</p>
            <p className="text-sm text-[#57534E]">
              {result.paid
                ? `${money(result.total)} recorded as Cash / UPI. ${result.stockAdjusted === false ? 'Existing stock was left unchanged, as requested.' : 'Inventory has been updated.'}`
                : `Collect ${money(result.total)} through the fixed-amount Razorpay link. Inventory is reserved until payment is confirmed or the link expires.`}
            </p>
            {result.customerEmail && (
              <p className={`text-sm ${result.emailed ? 'text-[#2F5D3A]' : 'text-[#78281F]'}`}>
                {result.emailed ? `Bill and payment details emailed to ${result.customerEmail}.` : `The bill email could not be sent to ${result.customerEmail}. Share the WhatsApp link instead.`}
              </p>
            )}
            {result.paymentUrl && <a href={result.paymentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex px-5 py-3 rounded-full bg-[#1C1917] text-[#FAF8F5] text-sm">Open Razorpay payment link</a>}
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <a href={whatsappLink} target="_blank" rel="noopener noreferrer" className="px-5 py-3 rounded-full bg-[#25D366] text-white text-sm">Send bill on WhatsApp</a>
              <button type="button" onClick={() => navigator.clipboard?.writeText(result.paymentUrl || result.billUrl)} className="px-5 py-3 rounded-full border border-[#1C1917]/20 text-sm cursor-pointer">Copy {result.paymentUrl ? 'payment link' : 'bill link'}</button>
              <button type="button" onClick={() => { setResult(null); setCart([]); setCustomerName(''); setCustomerPhone(''); setCustomerEmail(''); setDiscountValue(''); setPaymentReference(''); setIsPastSale(false); setSoldAt(''); }} className="px-5 py-3 rounded-full bg-[#1C1917] text-[#FAF8F5] text-sm cursor-pointer">New bill</button>
            </div>
          </div>
        ) : (
          <div className="grid md:grid-cols-2 gap-6 p-6">
            <section className="space-y-3">
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search product or SKU"
                className="w-full bg-white border border-[#1C1917]/15 rounded-full px-4 py-2.5 text-sm focus:outline-none focus:border-[#B88E3E]" />
              <ul className="space-y-2 max-h-[52vh] overflow-y-auto">
                {matches.map((p) => (
                  <li key={p.id} className="bg-white rounded-xl p-3">
                    <p className="text-sm font-medium">{p.name}</p>
                    <p className="text-[11px] text-[#78716C]">{p.sku} · {money(p.price)}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {(p.product_variants || []).map((v) => {
                        const available = v.stock_quantity - v.reserved_quantity;
                        const unitPrice = Number(v.price_override ?? p.price);
                        return (
                          <button key={v.id} type="button" onClick={() => addVariant(p, v)} disabled={!v.is_active || available <= 0}
                            className="text-xs px-3 py-1.5 rounded-full border border-[#1C1917]/15 hover:border-[#B88E3E] disabled:opacity-40 cursor-pointer">
                            {v.color || v.variant_name} · {money(unitPrice)} · {available > 0 ? `${available} left` : 'sold out'}
                          </button>
                        );
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section className="space-y-4">
              <div className="bg-white rounded-xl p-4">
                <p className="text-xs uppercase tracking-wider text-[#78716C] mb-2">Bill</p>
                {cart.length === 0 && <p className="text-sm text-[#78716C]">No items yet.</p>}
                <ul className="space-y-2">
                  {cart.map((l) => (
                    <li key={l.variantId} className="flex items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 truncate">{l.name} <span className="text-[#78716C]">({l.label})</span></span>
                      <span className="flex items-center gap-2">
                        <button type="button" onClick={() => changeQty(l.variantId, -1)} className="w-7 h-7 rounded-full border cursor-pointer">−</button>
                        <span className="w-5 text-center tabular-nums">{l.quantity}</span>
                        <button type="button" onClick={() => changeQty(l.variantId, 1)} className="w-7 h-7 rounded-full border cursor-pointer">+</button>
                        <span className="w-20 text-right tabular-nums">{money(l.price * l.quantity)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 pt-3 border-t border-[#1C1917]/10 space-y-2 text-sm">
                  <div className="flex justify-between"><span>MRP subtotal</span><span>{money(subtotal)}</span></div>
                  <div className="grid grid-cols-[1fr_1.35fr] gap-2">
                    <select value={discountType} onChange={(e) => setDiscountType(e.target.value as DiscountType)} className="min-w-0 border border-[#1C1917]/15 rounded-lg px-2 py-2 text-sm bg-white">
                      <option value="amount">Discount (₹)</option>
                      <option value="percentage">Discount (%)</option>
                    </select>
                    <input value={discountValue} onChange={(e) => setDiscountValue(e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))} placeholder={discountType === 'amount' ? 'Discount amount' : 'Discount percentage'} inputMode="decimal" min="0" max={discountType === 'percentage' ? 100 : subtotal} type="number" className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                  </div>
                  {discount > 0 && <div className="flex justify-between text-[#78281F]"><span>Discount applied</span><span>− {money(discount)}</span></div>}
                  <div className="flex justify-between font-semibold text-base pt-2 border-t border-[#1C1917]/10"><span>Total to collect</span><span>{money(total)}</span></div>
                </div>
                <p className="text-[11px] text-[#78716C] mt-1">Catalog MRP includes GST. The staff discount is deducted from the bill and allocated to each order line for reports.</p>
              </div>

              <div className="bg-white rounded-xl p-4 space-y-3">
                <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Customer name *"
                  className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                <input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="WhatsApp number * (10 digits)" inputMode="tel"
                  className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                <input value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="Email (optional, bill and payment link emailed if given)"
                  className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
              </div>

              <div className="bg-white rounded-xl p-4 space-y-3">
                <p className="text-xs uppercase tracking-wider text-[#78716C]">Payment method</p>
                <div className="grid grid-cols-2 gap-2">
                  {([
                    { v: 'manual', l: 'Cash / UPI' },
                    { v: 'razorpay_link', l: 'Razorpay Payment Link' },
                  ] as Array<{ v: PaymentMode; l: string }>).map((opt) => (
                    <button key={opt.v} type="button" onClick={() => { setPaymentMode(opt.v); if (opt.v === 'razorpay_link') setIsPastSale(false); }}
                      className={`py-2.5 px-2 rounded-full text-xs border cursor-pointer ${paymentMode === opt.v ? 'bg-[#1C1917] text-[#FAF8F5] border-[#1C1917]' : 'border-[#1C1917]/15'}`}>
                      {opt.l}
                    </button>
                  ))}
                </div>
                {paymentMode === 'manual' && (
                  <input value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)}
                    placeholder="UPI transaction ID / cash note (optional)"
                    className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                )}
                {paymentMode === 'razorpay_link' && (
                  <p className="text-[11px] text-[#78716C]">Creates a fixed-amount, single-use Razorpay Payment Link for the discounted total. It is sent in the bill email/WhatsApp message.</p>
                )}
              </div>

              <div className="bg-white rounded-xl p-4 space-y-3">
                <input value={exhibitionName} onChange={(e) => setExhibitionName(e.target.value)} placeholder="Exhibition or event name (optional)"
                  className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={isPastSale} disabled={paymentMode !== 'manual'} onChange={(e) => setIsPastSale(e.target.checked)} />
                  This is a past sale (entering an earlier sale)
                </label>
                {isPastSale && (
                  <div className="space-y-2 pl-6">
                    <input type="date" value={soldAt} max={today} onChange={(e) => setSoldAt(e.target.value)}
                      className="w-full border border-[#1C1917]/15 rounded-lg px-3 py-2 text-sm" />
                    <label className="flex items-start gap-2 text-xs text-[#57534E] cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={adjustStock} onChange={(e) => setAdjustStock(e.target.checked)} />
                      Reduce stock for these items. Leave unticked if the stock was already removed at the time of the sale.
                    </label>
                  </div>
                )}
              </div>

              {message && <p role="status" className="text-sm text-[#78281F]">{message}</p>}
              <button type="button" onClick={createBill} disabled={busy || cart.length === 0}
                className="w-full py-3.5 rounded-full bg-[#1C1917] text-[#FAF8F5] text-sm tracking-wide disabled:opacity-50 cursor-pointer">
                {busy ? 'Saving...' : paymentMode === 'razorpay_link' ? `Create Razorpay link · ${money(total)}` : `Record Cash / UPI · ${money(total)}`}
              </button>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
