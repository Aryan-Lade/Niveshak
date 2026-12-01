// Everything the terminal keeps on this device: journal trades, community
// posts, feedback notes, lesson progress and the watchlist. There is no
// account system yet, so nothing here leaves the browser.

import { store, uid } from './util.js';

// ---------------------------------------------------------------- journal

export const journal = {
  all() {
    return store.load('journal', []).sort((a, b) => (a.date === b.date ? a.created - b.created : a.date < b.date ? -1 : 1));
  },
  add(trade) {
    const trades = store.load('journal', []);
    trades.push({ id: uid(), created: Date.now(), ...trade });
    store.save('journal', trades);
  },
  remove(id) {
    store.save('journal', store.load('journal', []).filter((t) => t.id !== id));
  },
};

/** Gross P&L of one closed trade, in rupees, before charges. */
export function tradePnl(trade) {
  const direction = trade.side === 'short' ? -1 : 1;
  return (trade.exit - trade.entry) * trade.qty * direction - (trade.charges || 0);
}

/** R multiple: P&L divided by the amount risked to the planned stop. Null when no stop was logged. */
export function tradeR(trade) {
  if (!trade.stop || trade.stop === trade.entry) return null;
  return tradePnl(trade) / (Math.abs(trade.entry - trade.stop) * trade.qty);
}

export function journalStats(trades) {
  const results = trades.map(tradePnl);
  const wins = results.filter((p) => p > 0);
  const losses = results.filter((p) => p < 0);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const rs = trades.map(tradeR).filter((r) => r !== null);
  return {
    count: trades.length,
    net: sum(results),
    winRate: trades.length ? wins.length / trades.length : null,
    avgWin: wins.length ? sum(wins) / wins.length : null,
    avgLoss: losses.length ? sum(losses) / losses.length : null,
    profitFactor: losses.length ? sum(wins) / Math.abs(sum(losses)) : null,
    avgR: rs.length ? sum(rs) / rs.length : null,
    best: results.length ? Math.max(...results) : null,
    worst: results.length ? Math.min(...results) : null,
  };
}

/** Trades inside a named period. Indian financial year runs 1 April to 31 March. */
export function filterPeriod(trades, period) {
  const now = new Date();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let from = '0000-00-00';
  if (period === 'month') from = iso(new Date(now.getFullYear(), now.getMonth(), 1));
  else if (period === '30d') from = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30));
  else if (period === 'fy') from = iso(new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1));
  return trades.filter((t) => t.date >= from);
}

// ---------------------------------------------------------------- community

const hoursAgo = (h) => Date.now() - h * 3600 * 1000;

/** Shown until real posts exist, and labelled as samples in the feed. */
const SAMPLE_POSTS = [
  { id: 'sample-1', sample: true, author: 'Meera', tag: 'setup', symbol: 'HDFCBANK', created: hoursAgo(3), likes: 4,
    text: 'Waited for the retest of the morning demand zone instead of chasing the open. Entry near the top of the zone, stop under it. Took half off at R1.' },
  { id: 'sample-2', sample: true, author: 'Rohan', tag: 'analysis', symbol: '', created: hoursAgo(9), likes: 7,
    text: 'Breadth peaked before 11 and kept slipping while the index held. That divergence kept me out of fresh longs after lunch.' },
  { id: 'sample-3', sample: true, author: 'Farah', tag: 'learning', symbol: '', created: hoursAgo(30), likes: 11,
    text: 'Thirty trades into journaling. Win rate is 47% but average win is 1.8x average loss, so the account is up. I would not have believed that without the numbers.' },
  { id: 'sample-4', sample: true, author: 'Dev', tag: 'analysis', symbol: 'TATASTEEL', created: hoursAgo(52), likes: 2,
    text: 'Up 2% on falling OI. That reads as short covering, not fresh buying, so I passed. It gave most of it back by the close.' },
];

export const posts = {
  all() {
    const mine = store.load('posts', []);
    const hidden = new Set(store.load('posts.hidden', []));
    const likes = store.load('posts.likes', {});
    return [...mine, ...SAMPLE_POSTS.filter((p) => !hidden.has(p.id))]
      .map((p) => ({ ...p, liked: Boolean(likes[p.id]), likes: (p.likes || 0) + (likes[p.id] ? 1 : 0) }))
      .sort((a, b) => b.created - a.created);
  },
  add(post) {
    const mine = store.load('posts', []);
    mine.push({ id: uid(), created: Date.now(), likes: 0, mine: true, ...post });
    store.save('posts', mine);
  },
  remove(id) {
    store.save('posts', store.load('posts', []).filter((p) => p.id !== id));
  },
  hideSamples() {
    store.save('posts.hidden', SAMPLE_POSTS.map((p) => p.id));
  },
  toggleLike(id) {
    const likes = store.load('posts.likes', {});
    if (likes[id]) delete likes[id]; else likes[id] = true;
    store.save('posts.likes', likes);
  },
};

export const POST_TAGS = { setup: 'Trade setup', analysis: 'Analysis', learning: 'Learning', question: 'Question' };

// ---------------------------------------------------------------- feedback

export const feedback = {
  all: () => store.load('feedback', []).sort((a, b) => b.created - a.created),
  add(note) {
    const notes = store.load('feedback', []);
    notes.push({ id: uid(), created: Date.now(), ...note });
    store.save('feedback', notes);
  },
  remove(id) {
    store.save('feedback', store.load('feedback', []).filter((n) => n.id !== id));
  },
};

export const FEEDBACK_KINDS = { idea: 'Idea', bug: 'Bug', data: 'Data issue' };

// ---------------------------------------------------------------- lessons & watchlist

export const progress = {
  done: () => new Set(store.load('progress', [])),
  toggle(lessonId) {
    const done = progress.done();
    if (done.has(lessonId)) done.delete(lessonId); else done.add(lessonId);
    store.save('progress', [...done]);
    return done.has(lessonId);
  },
};

export const watchlist = {
  all: () => store.load('watchlist', []),
  has: (symbol) => store.load('watchlist', []).includes(symbol),
  toggle(symbol) {
    const list = store.load('watchlist', []);
    const next = list.includes(symbol) ? list.filter((s) => s !== symbol) : [...list, symbol];
    store.save('watchlist', next);
    return next.includes(symbol);
  },
};

export const LOCAL_KEYS = ['journal', 'posts', 'posts.hidden', 'posts.likes', 'feedback', 'progress', 'watchlist', 'reviews'];

export const REVIEW_FEATURES = [
  'Order-block zones',
  'Sector flow & breadth',
  'OI build-up & boards',
  'Session replay',
  'Journal & analytics',
];

const CURATED_REVIEWS = [
  {
    id: 'rev-1',
    sample: true,
    author: 'Aarav Mehta',
    role: 'Intraday F&O Trader · Mumbai',
    rating: 5,
    feature: 'Order-block zones',
    text: 'Having the 5-minute demand and supply zones plotted automatically alongside floor pivots saves me 20 minutes before 09:30. I stop chasing breakouts and wait cleanly for retests.',
  },
  {
    id: 'rev-2',
    sample: true,
    author: 'Sneha Kulkarni',
    role: 'Swing & Positional Trader · Pune',
    rating: 5,
    feature: 'Sector flow & breadth',
    text: 'The Flow map and sector leader/laggard view make rotation obvious at a glance. Whenever Capital Markets or PSU Banks diverge from breadth, it keeps me on the right side of the index.',
  },
  {
    id: 'rev-3',
    sample: true,
    author: 'Vikramaditya Nair',
    role: 'Options Trader · Bengaluru',
    rating: 5,
    feature: 'OI build-up & boards',
    text: 'Separating genuine Long build-up from Short covering on the Bullish board is so clean. The choppy filter removes sideways noise so only directional setups surface.',
  },
  {
    id: 'rev-4',
    sample: true,
    author: 'Priya Sharma',
    role: 'Part-time Equity Trader · New Delhi',
    rating: 5,
    feature: 'Session replay',
    text: 'Even after 15:30 market close, the site stays open so I can scrub the session ribbon back to 10:15 or 13:00 and study how order-block setups played out without rushing.',
  },
  {
    id: 'rev-5',
    sample: true,
    author: 'Kabir Malhotra',
    role: 'Prop Desk Analyst · Gurugram',
    rating: 4,
    feature: 'Journal & analytics',
    text: 'Logging R-multiples right from the stock drawer into the Journal changed how I size positions. Seeing setup-wise profit factor next to daily market flow keeps discipline tight.',
  },
  {
    id: 'rev-6',
    sample: true,
    author: 'Ritu Deshmukh',
    role: 'Price Action Trader · Ahmedabad',
    rating: 5,
    feature: 'Order-block zones',
    text: 'Zero clutter, fast keyboard search with Ctrl+K, and honest risk-to-reward math on every card. Easily the cleanest NSE F&O terminal workflow I have used.',
  },
];

export const reviews = {
  all() {
    const mine = store.load('reviews', []).map((r) => ({ ...r, mine: true }));
    return [...mine, ...CURATED_REVIEWS];
  },
  add(review) {
    const mine = store.load('reviews', []);
    mine.unshift({ id: uid(), created: Date.now(), mine: true, ...review });
    store.save('reviews', mine);
  },
  remove(id) {
    store.save('reviews', store.load('reviews', []).filter((r) => r.id !== id));
  },
  summary() {
    const all = reviews.all();
    const total = all.reduce((acc, r) => acc + Number(r.rating || 5), 0);
    return { count: all.length, avg: all.length ? total / all.length : 5 };
  },
};

export function exportLocalData() {
  const out = {};
  for (const key of [...LOCAL_KEYS, 'settings']) out[key] = store.load(key, null);
  return out;
}

export function clearLocalData() {
  for (const key of LOCAL_KEYS) store.remove(key);
}
