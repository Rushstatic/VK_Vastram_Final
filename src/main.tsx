import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { AppErrorBoundary } from './components/common/AppErrorBoundary';
import { ReviewLinkPage } from './components/reviews/ReviewLinkPage';
import { ReviewStorePage } from './components/reviews/ReviewStorePage';
import { BillPage } from './components/bill/BillPage';
import './index.css';

// /review/<token> is a standalone page for the emailed review link (no storefront shell, no login).
const reviewMatch = window.location.pathname.match(/^\/review\/([A-Za-z0-9_-]{30,80})\/?$/);
const isReviewLookup = /^\/review\/?$/.test(window.location.pathname);
const billMatch = window.location.pathname.match(/^\/bill\/(VKV-[0-9A-Za-z-]+)\/?$/);

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    {billMatch ? <BillPage orderNumber={billMatch[1]} signature={new URLSearchParams(window.location.search).get('k') || ''} /> : reviewMatch ? <ReviewLinkPage token={reviewMatch[1]} /> : isReviewLookup ? <ReviewStorePage /> : <App />}
  </AppErrorBoundary>
);
