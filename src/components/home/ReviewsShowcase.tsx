import React, { useEffect, useRef, useState } from 'react';
import { Star, ChevronLeft, ChevronRight, BadgeCheck, Quote } from 'lucide-react';
import { PageView } from '../../types';
import { buildStoreShareLink } from '../../lib/reviewShare';

interface ReviewProduct { name: string; slug: string; rating: number; image: string }
interface ReviewItem {
  id: string;
  feedback: string;
  displayName: string;
  overallRating: number;
  photos?: string[];
  products: ReviewProduct[];
  verified?: boolean;
  createdAt?: string;
}

const formatDate = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

const Stars: React.FC<{ value: number }> = ({ value }) => (
  <span className="inline-flex items-center gap-0.5" aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => (
      <Star key={n} className={`w-4 h-4 ${n <= Math.round(value) ? 'fill-[#B88E3E] text-[#B88E3E]' : 'text-[#D6CFC2]'}`} />
    ))}
  </span>
);

/** One review card: rounded, shadowed, equal height. Photo first (never cropped), VK logo when there is none. */
const ReviewCard: React.FC<{ item: ReviewItem; onNavigate?: (page: PageView) => void }> = ({ item, onNavigate }) => {
  const product = item.products[0];
  const photo = item.photos && item.photos.length > 0 ? item.photos[0] : '';
  return (
    <article className="group flex flex-col h-full overflow-hidden rounded-2xl bg-[#FAF8F5] shadow-[0_2px_10px_rgba(28,25,23,0.08)] transition-all duration-300 hover:-translate-y-1 hover:shadow-[0_18px_40px_-16px_rgba(120,40,31,0.35)]">
      {photo ? (
        <div className="bg-[#F4EFE6]">
          <img src={photo} alt={`Photo shared by ${item.displayName}`} loading="lazy" decoding="async" className="block w-full h-auto max-h-[420px] object-contain mx-auto" />
        </div>
      ) : (
        <div className="bg-[#F4EFE6] h-40 flex items-center justify-center">
          <img src="/vk-vastram-logo.png" alt="VK VASTRAM" loading="lazy" decoding="async" className="w-2/3 max-w-[200px] h-auto object-contain opacity-70" />
        </div>
      )}
      <div className="flex flex-col flex-1 p-6">
        <div className="flex items-start justify-between">
          <Stars value={item.overallRating || 5} />
          <Quote className="w-6 h-6 text-[#B88E3E]/30" aria-hidden="true" />
        </div>
        <p className="font-serif text-[17px] leading-relaxed text-[#1C1917] mt-3 line-clamp-5">“{item.feedback}”</p>
        {product && (
          <button type="button" onClick={() => product.slug && onNavigate?.({ type: 'product', slug: product.slug })}
            className="mt-4 self-start max-w-full truncate text-[11px] text-[#78281F] bg-[#F4EFE6] border border-[#B88E3E]/30 rounded-full px-3 py-1.5 hover:bg-[#EFE9DC] cursor-pointer">
            {product.name}{item.products.length > 1 ? ` +${item.products.length - 1}` : ''}
          </button>
        )}
        <div className="mt-auto pt-5 flex items-center justify-between gap-3 text-sm">
          <div>
            <p className="font-medium text-[#1C1917]">{item.displayName}</p>
            {item.createdAt && <p className="text-[11px] text-[#78716C]">{formatDate(item.createdAt)}</p>}
          </div>
          {item.verified && (
            <span className="inline-flex items-center gap-1 text-[#2F5D3A] whitespace-nowrap text-xs">
              <BadgeCheck className="w-3.5 h-3.5" aria-hidden="true" /> Verified
            </span>
          )}
        </div>
      </div>
    </article>
  );
};

/**
 * Customer reviews.
 *  - variant "marquee" (homepage): a continuous slow slide. Pauses on hover or touch, and on the arrows.
 *    Turned off for visitors who prefer reduced motion.
 *  - variant "grid" (product page): a static grid of that product's reviews.
 */
export const ReviewsShowcase: React.FC<{
  variant?: 'marquee' | 'grid';
  productSlug?: string;
  onNavigate?: (page: PageView) => void;
}> = ({ variant = 'marquee', productSlug, onNavigate }) => {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [stats, setStats] = useState<{ average: number; count: number }>({ average: 0, count: 0 });
  const trackRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);

  useEffect(() => {
    let active = true;
    const query = productSlug ? `?product=${encodeURIComponent(productSlug)}` : '';
    fetch(`/api/reviews/showcase${query}`)
      .then((r) => r.json())
      .then((data) => {
        if (!active || !data?.success) return;
        setItems(Array.isArray(data.items) ? data.items.filter((i: ReviewItem) => i.feedback).slice(0, 12) : []);
        setStats(data.stats || { average: 0, count: 0 });
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [productSlug]);

  // Continuous slide: scroll the track a little every frame; the list is repeated so it loops seamlessly.
  useEffect(() => {
    if (variant !== 'marquee' || items.length < 2) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const track = trackRef.current;
    if (!track) return;
    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      const elapsed = now - last;
      last = now;
      if (!pausedRef.current) {
        track.scrollLeft += elapsed * 0.035; // about 35 px per second
        const half = track.scrollWidth / 2;
        if (track.scrollLeft >= half) track.scrollLeft -= half;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [variant, items.length]);

  const pause = () => { pausedRef.current = true; };
  const resume = () => { pausedRef.current = false; };

  const slide = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const card = track.firstElementChild as HTMLElement | null;
    track.scrollBy({ left: direction * ((card?.offsetWidth || 300) + 24), behavior: 'smooth' });
  };

  if (stats.count === 0 || items.length === 0) return null;

  const heading = variant === 'marquee'
    ? 'What our loved customers are saying'
    : 'What customers say about this saree';

  const looping = variant === 'marquee' ? [...items, ...items] : items;

  return (
    <section aria-labelledby="ratings-heading" className="bg-white py-14 sm:py-20 overflow-hidden">
      <div className="max-w-7xl mx-auto px-5 sm:px-8">
        <div className="text-center">
          <h2 id="ratings-heading" className="font-sans text-2xl sm:text-4xl font-semibold text-[#1C1917]">{heading}</h2>
          <div className="mt-4 inline-flex items-center gap-2 text-sm text-[#1C1917]">
            <Stars value={stats.average} />
            <span className="font-semibold">{stats.average.toFixed(2)}</span>
            <span aria-hidden="true">★</span>
            <span className="text-[#57534E]">({stats.count})</span>
          </div>
        </div>

        <div className="relative mt-10" onMouseEnter={pause} onMouseLeave={resume} onTouchStart={pause} onTouchEnd={resume} onFocus={pause} onBlur={resume}>
          {variant === 'marquee' && (
            <>
              <button type="button" onClick={() => slide(-1)} aria-label="Previous reviews"
                className="hidden sm:flex absolute -left-3 top-1/3 z-10 w-10 h-10 items-center justify-center rounded-full bg-white shadow-md hover:bg-[#FAF8F5] cursor-pointer">
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button type="button" onClick={() => slide(1)} aria-label="Next reviews"
                className="hidden sm:flex absolute -right-3 top-1/3 z-10 w-10 h-10 items-center justify-center rounded-full bg-white shadow-md hover:bg-[#FAF8F5] cursor-pointer">
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          {variant === 'marquee' ? (
            <div ref={trackRef} className="flex items-stretch gap-6 overflow-x-auto py-4 px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {looping.map((item, index) => (
                <div key={`${item.id}-${index}`} className="shrink-0 w-[80%] sm:w-[calc(33.333%-16px)] lg:w-[calc(25%-18px)]">
                  <ReviewCard item={item} onNavigate={onNavigate} />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {looping.map((item) => (
                <ReviewCard key={item.id} item={item} onNavigate={onNavigate} />
              ))}
            </div>
          )}
        </div>

        {variant === 'marquee' && (
          <div className="mt-8 text-center">
            <a href={buildStoreShareLink(stats.average, stats.count)} target="_blank" rel="noopener noreferrer"
              className="inline-block rounded-full bg-[#25D366] text-white px-6 py-3 text-sm tracking-[0.12em] uppercase">
              Share on WhatsApp
            </a>
          </div>
        )}
      </div>
    </section>
  );
};
