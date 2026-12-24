import React, { useEffect, useState } from 'react';

interface Bill {
  orderNumber: string;
  customerName: string;
  createdAt: string;
  paid: boolean;
  cancelled: boolean;
  refundReview?: boolean;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  qrImageUrl: string | null;
  paymentUrl?: string | null;
  items: Array<{ name: string; quantity: number; amount: number }>;
}

const money = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Customer bill page opened from the bill share link. Verifies Razorpay redirects and refreshes payment state. */
export const BillPage: React.FC<{ orderNumber: string; signature: string }> = ({ orderNumber, signature }) => {
  const [bill, setBill] = useState<Bill | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let timer: number | undefined;
    let active = true;
    const load = () => {
      fetch(`/api/bills/${encodeURIComponent(orderNumber)}?k=${encodeURIComponent(signature)}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((data) => {
          if (!active) return;
          if (data.success) {
            setBill(data.bill);
            if (!data.bill.paid && !data.bill.cancelled) timer = window.setTimeout(load, 5000);
          } else setError(data.error || 'This bill link is not valid.');
        })
        .catch(() => active && setError('Could not load the bill. Check your connection.'));
    };

    // Razorpay adds these fields to callback_url after checkout. Submit them to the server;
    // never trust the browser redirect alone as proof of payment.
    const query = new URLSearchParams(window.location.search);
    const callback = {
      paymentLinkId: query.get('razorpay_payment_link_id') || '',
      referenceId: query.get('razorpay_payment_link_reference_id') || '',
      linkStatus: query.get('razorpay_payment_link_status') || '',
      paymentId: query.get('razorpay_payment_id') || '',
      signature: query.get('razorpay_signature') || '',
    };
    if (callback.paymentLinkId && callback.referenceId && callback.linkStatus && callback.paymentId && callback.signature) {
      void fetch(`/api/bills/${encodeURIComponent(orderNumber)}/payment-link-callback`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(callback),
      }).catch(() => undefined).finally(() => { if (active) load(); });
      ['razorpay_payment_link_id','razorpay_payment_link_reference_id','razorpay_payment_link_status','razorpay_payment_id','razorpay_signature'].forEach((key) => query.delete(key));
      const cleanUrl = `${window.location.pathname}${query.toString() ? `?${query.toString()}` : ''}`;
      window.history.replaceState({}, '', cleanUrl);
    } else {
      load();
    }
    return () => { active = false; if (timer) window.clearTimeout(timer); };
  }, [orderNumber, signature]);

  return (
    <div className="min-h-screen bg-[#FAF8F5] text-[#1C1917]">
      <header className="border-b border-[#1C1917]/10 py-5 text-center">
        <a href="/" className="font-serif tracking-[0.3em] text-lg text-[#78281F] uppercase">VK VASTRAM</a>
      </header>
      <main className="max-w-md mx-auto px-5 py-10">
        {error && <p className="text-center text-sm text-[#78281F]">{error}</p>}
        {!bill && !error && <p className="text-center text-sm text-[#78716C]">Loading your bill...</p>}
        {bill && (
          <div className="bg-white rounded-2xl shadow-[0_2px_14px_rgba(28,25,23,0.08)] p-6 space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[10px] uppercase tracking-[0.2em] text-[#B88E3E]">Bill</p>
                <p className="font-mono text-sm mt-1">{bill.orderNumber}</p>
                <p className="text-xs text-[#78716C] mt-1">{new Date(bill.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
              </div>
              <span className={`text-[11px] px-2.5 py-1 rounded-full ${bill.paid ? 'bg-[#E6F2EA] text-[#2F5D3A]' : 'bg-[#F4EFE6] text-[#78281F]'}`}>
                {bill.cancelled ? (bill.paid ? 'Payment received · Review needed' : 'Cancelled') : bill.paid ? 'Paid' : 'Payment pending'}
              </span>
            </div>
            <p className="text-sm">For {bill.customerName}</p>

            <ul className="divide-y divide-[#1C1917]/10 text-sm">
              {bill.items.map((item, i) => (
                <li key={i} className="flex justify-between gap-3 py-2">
                  <span>{item.name} <span className="text-[#78716C]">× {item.quantity}</span></span>
                  <span className="tabular-nums">{money(item.amount)}</span>
                </li>
              ))}
            </ul>
            <div className="text-sm space-y-1.5 border-t border-[#1C1917]/10 pt-3">
              <div className="flex justify-between"><span>Subtotal</span><span>{money(bill.subtotal)}</span></div>
              {bill.discount > 0 && <div className="flex justify-between"><span>Discount</span><span>- {money(bill.discount)}</span></div>}
              <div className="flex justify-between text-[#57534E]"><span>GST (included)</span><span>{money(bill.tax)}</span></div>
              <div className="flex justify-between font-semibold text-base pt-1"><span>Total</span><span>{money(bill.total)}</span></div>
            </div>

            {!bill.paid && bill.paymentUrl && (
              <div className="text-center border-t border-[#1C1917]/10 pt-5 space-y-3">
                <p className="text-sm">Pay {money(bill.total)} securely through Razorpay.</p>
                <a href={bill.paymentUrl} target="_blank" rel="noopener noreferrer" className="inline-flex px-6 py-3 rounded-full bg-[#1C1917] text-white text-sm">Pay {money(bill.total)} with Razorpay</a>
                <p className="text-[11px] text-[#78716C]">This page updates automatically after Razorpay confirms the payment.</p>
              </div>
            )}
            {!bill.paid && !bill.paymentUrl && bill.qrImageUrl && (
              <div className="text-center border-t border-[#1C1917]/10 pt-5">
                <p className="text-sm">Scan with any UPI app to pay {money(bill.total)}</p>
                <img src={bill.qrImageUrl} alt={`UPI QR to pay ${money(bill.total)} for ${bill.orderNumber}`} className="mx-auto mt-3 w-56 h-56 object-contain" />
                <p className="text-[11px] text-[#78716C] mt-2">This page updates automatically when payment is received.</p>
              </div>
            )}
            {bill.cancelled && !bill.paid && <p className="text-center text-sm text-[#78281F] border-t border-[#1C1917]/10 pt-5">This bill has expired or was cancelled. Payment is no longer available through this link.</p>}
            {bill.paid && bill.refundReview && <p className="text-center text-sm text-[#78281F] border-t border-[#1C1917]/10 pt-5">Your payment arrived after this bill's stock reservation closed. Please contact VK VASTRAM for assistance with the order.</p>}
            {bill.paid && !bill.refundReview && <p className="text-center text-sm text-[#2F5D3A] border-t border-[#1C1917]/10 pt-5">Thank you. Your payment is received.</p>}
          </div>
        )}
      </main>
    </div>
  );
};
