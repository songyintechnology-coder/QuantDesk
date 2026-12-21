// Optional real market data through Alpaca (https://alpaca.markets). Trading uses each user's own broker keys (brokers.js).
// Enabled only when ALPACA_KEY_ID and ALPACA_SECRET_KEY are set.
const KEY = process.env.ALPACA_KEY_ID, SECRET = process.env.ALPACA_SECRET_KEY;
const DATA = 'https://data.alpaca.markets';
const H = () => ({ 'APCA-API-KEY-ID': KEY, 'APCA-API-SECRET-KEY': SECRET, 'content-type': 'application/json' });
export const alpacaConfigured = () => !!(KEY && SECRET);

async function get(url) { const r = await fetch(url, { headers: H() }); if (!r.ok) throw new Error(`Alpaca ${r.status}: ${(await r.text()).slice(0, 200)}`); return r.json(); }
const cryptoPair = (s) => `${s}/USD`;
const toBar = (b) => ({ t: new Date(b.t).setHours(0, 0, 0, 0), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });

async function bars(path, symbols) {
  const out = {}; let token = '';
  const start = new Date(Date.now() - 900 * 864e5).toISOString();
  do {
    const j = await get(`${DATA}${path}?symbols=${encodeURIComponent(symbols.join(','))}&timeframe=1Day&start=${start}&limit=10000${path.includes('stocks') ? '&adjustment=split&feed=iex' : ''}${token ? `&page_token=${token}` : ''}`);
    for (const [s, arr] of Object.entries(j.bars || {})) (out[s] ||= []).push(...arr.map(toBar));
    token = j.next_page_token || '';
  } while (token);
  return out;
}

export async function startAlpacaFeed(platform, logger = console) {
  const mk = platform.market, stocks = mk.list().filter((m) => m.type === 'stock').map((m) => m.s), cryptos = mk.list().filter((m) => m.type === 'crypto').map((m) => m.s);
  try {
    const sb = await bars('/v2/stocks/bars', stocks); for (const [s, cs] of Object.entries(sb)) mk.setHistory(s, cs);
    const cb = await bars('/v1beta3/crypto/us/bars', cryptos.map(cryptoPair)); for (const [p, cs] of Object.entries(cb)) mk.setHistory(p.split('/')[0], cs);
    platform.refresh(); platform.scan('real data loaded');
    platform.log('info', `Real market data connected: ${mk.list().filter((m) => m.real).length} symbols from Alpaca`);
  } catch (e) { logger.error('Alpaca history failed, staying on simulated feed:', e.message); return; }
  const poll = async () => {
    try {
      const st = await get(`${DATA}/v2/stocks/trades/latest?symbols=${stocks.join(',')}&feed=iex`);
      for (const [s, t] of Object.entries(st.trades || {})) mk.applyQuote(s, t.p, t.s, Date.parse(t.t));
      const ct = await get(`${DATA}/v1beta3/crypto/us/latest/trades?symbols=${encodeURIComponent(cryptos.map(cryptoPair).join(','))}`);
      for (const [p, t] of Object.entries(ct.trades || {})) mk.applyQuote(p.split('/')[0], t.p, t.s, Date.parse(t.t));
    } catch (e) { logger.error('Alpaca quote poll:', e.message); }
  };
  const seen = new Set();
  const news = async () => {
    try {
      const j = await get(`${DATA}/v1beta1/news?symbols=${[...stocks, ...cryptos.map((c) => c + 'USD')].join(',')}&limit=30`);
      for (const n of (j.news || []).reverse()) {
        if (seen.has(n.id)) continue; seen.add(n.id);
        const s = (n.symbols || []).map((x) => x.replace(/USD$/, '')).find((x) => mk.get(x)); if (!s) continue;
        platform.emit('news', mk.addNews({ s, title: n.headline, source: n.source || 'Alpaca', url: n.url, t: Date.parse(n.created_at) }));
      }
    } catch (e) { logger.error('Alpaca news:', e.message); }
  };
  setInterval(poll, 5000); setInterval(news, 60000); poll(); news();
}
