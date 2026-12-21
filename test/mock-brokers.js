// Fake Alpaca + Binance endpoints for tests. Checks credentials and signatures the way the real APIs do.
import http from 'node:http';
import crypto from 'node:crypto';

export function startMockBrokers({ prices = {}, port = 0, tigerPublicKey = null } = {}) {
  const tig = { id: '20150001', accounts: [{ account: '21900000000000001', accountType: 'PAPER' }, { account: '50000001', accountType: 'STANDARD' }], cash: 100000, pos: {}, orders: {}, calls: [] };
  const alp = { key: 'PKTEST1234ABCD', secret: 'alpaca-secret-123', cash: 50000, pos: {}, orders: {}, calls: [] };
  const bin = { key: 'binance-key-123456', secret: 'binance-secret-123456', bal: { USDT: 20000, BNB: 1 }, calls: [] };
  const px = (s) => prices[s] ?? 100;
  const json = (res, code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let body = ''; for await (const c of req) body += c;
    if (u.pathname.startsWith('/v2/')) {
      alp.calls.push(`${req.method} ${u.pathname}`);
      if (req.headers['apca-api-key-id'] !== alp.key || req.headers['apca-api-secret-key'] !== alp.secret) return json(res, 401, { message: 'unauthorized.' });
      if (u.pathname === '/v2/account') return json(res, 200, { account_number: 'PA3XYZ9876', currency: 'USD', cash: String(alp.cash), non_marginable_buying_power: String(alp.cash), equity: String(alp.cash + Object.entries(alp.pos).reduce((a, [s, q]) => a + q * px(s), 0)) });
      if (u.pathname === '/v2/positions') return json(res, 200, Object.entries(alp.pos).filter(([, q]) => q > 0).map(([s, q]) => ({ symbol: s.includes('/') ? s.replace('/', '') : s, asset_class: s.includes('/') ? 'crypto' : 'us_equity', qty: String(q) })));
      if (u.pathname === '/v2/orders' && req.method === 'POST') {
        const o = JSON.parse(body), base = o.symbol.replace('/USD', ''), q = +o.qty, p = px(base);
        if (o.side === 'buy' && q * p > alp.cash) return json(res, 403, { message: 'insufficient buying power' });
        const id = crypto.randomUUID(); alp.orders[id] = { ...o, base, q, p, polls: 0 }; return json(res, 200, { id, status: 'accepted', filled_qty: '0' });
      }
      const m = u.pathname.match(/^\/v2\/orders\/(.+)$/);
      if (m) {
        const o = alp.orders[m[1]]; if (!o) return json(res, 404, { message: 'order not found' });
        if (req.method === 'DELETE') return json(res, 204, {});
        if (++o.polls < 2) return json(res, 200, { id: m[1], status: 'new', filled_qty: '0' });
        if (!o.done) { o.done = true; const key = o.symbol.includes('/') ? o.symbol : o.base; alp.pos[key] = (alp.pos[key] || 0) + (o.side === 'buy' ? o.q : -o.q); alp.cash += (o.side === 'buy' ? -1 : 1) * o.q * o.p; }
        return json(res, 200, { id: m[1], status: 'filled', filled_qty: String(o.q), filled_avg_price: String(o.p) });
      }
      return json(res, 404, { message: 'not found' });
    }
    if (u.pathname === '/gateway') {
      const q = JSON.parse(body), { sign, ...rest } = q; tig.calls.push(q.method);
      const content = Object.keys(rest).sort().map((k) => `${k}=${rest[k]}`).join('&');
      if (q.tiger_id !== tig.id) return json(res, 200, { code: 1010, message: 'tiger_id not found' });
      if (!tigerPublicKey || !crypto.createVerify('RSA-SHA1').update(content, 'utf8').verify(tigerPublicKey, sign, 'base64')) return json(res, 200, { code: 1000, message: 'sign check failed' });
      const b = JSON.parse(q.biz_content), ok = (data) => json(res, 200, { code: 0, message: 'success', data: JSON.stringify(data) });
      if (!tig.accounts.some((a) => a.account === b.account)) return json(res, 200, { code: 1200, message: 'account not authorized' });
      if (q.method === 'accounts') return ok({ items: tig.accounts.map((a) => ({ ...a, capability: 'CASH', status: 'Funded' })) });
      if (q.method === 'assets') return ok({ items: [{ account: b.account, buyingPower: tig.cash, cashBalance: tig.cash, netLiquidation: tig.cash, currency: 'USD' }] });
      if (q.method === 'positions') return ok({ items: Object.entries(tig.pos).filter(([, v]) => v > 0).map(([s, v]) => ({ symbol: s, position: v, averageCost: px(s) })) });
      if (q.method === 'place_order') {
        if (!Number.isInteger(b.total_quantity) || b.order_type !== 'MKT') return json(res, 200, { code: 1300, message: 'bad order' });
        const id = Math.floor(Math.random() * 1e12); tig.orders[id] = { ...b, polls: 0, p: px(b.symbol) }; return ok({ id });
      }
      if (q.method === 'orders') {
        const o = tig.orders[b.id]; if (!o) return json(res, 200, { code: 1400, message: 'order not found' });
        if (++o.polls < 2) return ok({ items: [{ id: b.id, status: 'Submitted', filledQuantity: 0 }] });
        if (!o.done) { o.done = true; const n = o.total_quantity * (o.action === 'BUY' ? 1 : -1); tig.pos[o.symbol] = (tig.pos[o.symbol] || 0) + n; tig.cash -= n * o.p + 1; }
        return ok({ items: [{ id: b.id, status: 'Filled', filledQuantity: o.total_quantity, avgFillPrice: o.p, commission: 1 }] });
      }
      if (q.method === 'cancel_order') return ok({ id: b.id });
      return json(res, 200, { code: 1500, message: 'unknown method' });
    }
    if (u.pathname.startsWith('/api/v3/')) {
      bin.calls.push(`${req.method} ${u.pathname}`);
      if (u.pathname === '/api/v3/exchangeInfo') return json(res, 200, { symbols: [{ symbol: u.searchParams.get('symbol'), filters: [{ filterType: 'LOT_SIZE', stepSize: '0.00010000', minQty: '0.00010000' }, { filterType: 'NOTIONAL', minNotional: '5.00' }] }] });
      const q = u.search.slice(1), sig = u.searchParams.get('signature'), unsigned = q.replace(/&signature=[0-9a-f]+$/, '');
      if (req.headers['x-mbx-apikey'] !== bin.key) return json(res, 401, { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' });
      if (sig !== crypto.createHmac('sha256', bin.secret).update(unsigned).digest('hex')) return json(res, 400, { code: -1022, msg: 'Signature for this request is not valid.' });
      if (u.pathname === '/api/v3/account') return json(res, 200, { canTrade: true, uid: 123456789, balances: Object.entries(bin.bal).map(([a, v]) => ({ asset: a, free: String(v), locked: '0' })) });
      if (u.pathname === '/api/v3/order' && req.method === 'POST') {
        const pair = u.searchParams.get('symbol'), base = pair.replace(/USDT$/, ''), side = u.searchParams.get('side'), qty = +u.searchParams.get('quantity'), p = px(base);
        if (Math.abs(qty * 1e4 - Math.round(qty * 1e4)) > 1e-6) return json(res, 400, { code: -1013, msg: 'Filter failure: LOT_SIZE' });
        if (side === 'BUY' && qty * p > bin.bal.USDT) return json(res, 400, { code: -2010, msg: 'Account has insufficient balance for requested action.' });
        if (side === 'SELL' && qty > (bin.bal[base] || 0) + 1e-9) return json(res, 400, { code: -2010, msg: 'Account has insufficient balance for requested action.' });
        const fee = side === 'BUY' ? qty * 0.001 : qty * p * 0.001;
        bin.bal.USDT += (side === 'BUY' ? -1 : 1) * qty * p - (side === 'SELL' ? fee : 0);
        bin.bal[base] = (bin.bal[base] || 0) + (side === 'BUY' ? qty - fee : -qty);
        return json(res, 200, { orderId: Math.floor(Math.random() * 1e9), status: 'FILLED', executedQty: String(qty), cummulativeQuoteQty: String(qty * p), fills: [{ price: String(p), qty: String(qty), commission: String(fee), commissionAsset: side === 'BUY' ? base : 'USDT' }] });
      }
      return json(res, 404, { msg: 'not found' });
    }
    json(res, 404, {});
  });
  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ url: `http://127.0.0.1:${srv.address().port}`, alp, bin, tig, prices, close: () => srv.close() })));
}
