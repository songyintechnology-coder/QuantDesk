// A small stand-in for the Stripe API: Checkout sessions, subscriptions, the customer portal,
// and the products/prices/portal/webhook calls of scripts/stripe-setup.mjs. Also signs webhook events.
import http from 'node:http';
import crypto from 'node:crypto';

// a[b][0][c]=1 -> { a: { b: { 0: { c: '1' } } } }
function parse(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) {
    const keys = k.replace(/\]/g, '').split('['); let o = out;
    keys.forEach((key, i) => { if (i === keys.length - 1) o[key] = v; else o = o[key] ||= {}; });
  }
  return out;
}

export async function startMockStripe() {
  let n = 0; const id = (p) => `${p}_${++n}`;
  const st = { sessions: {}, subs: {}, customers: {}, products: [], prices: [], hooks: [], configs: [], calls: [] };
  const now = () => Math.floor(Date.now() / 1000);
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x'), p = url.pathname.replace(/^\/v1\//, ''), q = { ...Object.fromEntries(url.searchParams), ...parse(body) };
      st.calls.push(`${req.method} ${p}`);
      const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
      if (req.headers.authorization !== 'Bearer sk_test_mock') return send(401, { error: { message: 'Invalid API Key provided' } });
      let m;
      if (req.method === 'POST' && p === 'checkout/sessions') {
        const s = { id: id('cs'), object: 'checkout.session', mode: q.mode, url: `https://checkout.stripe.test/${n}`, params: q };
        st.sessions[s.id] = s; return send(200, s);
      }
      if ((m = p.match(/^subscriptions\/(\w+)$/))) {
        const s = st.subs[m[1]]; if (!s) return send(404, { error: { message: 'No such subscription' } });
        if (req.method === 'POST') {
          if (q.cancel_at_period_end !== undefined) s.cancel_at_period_end = q.cancel_at_period_end === 'true';
          if (q.items?.[0]?.price) { s.items.data[0].price = { id: q.items[0].price }; s.lastProration = q.proration_behavior; }
          if (q.metadata) s.metadata = { ...s.metadata, ...q.metadata };
        }
        return send(200, s);
      }
      if (req.method === 'POST' && p === 'billing_portal/sessions') return send(200, { id: id('bps'), url: `https://billing.stripe.test/p/${q.customer}`, configuration: q.configuration || null });
      if (p === 'products') { if (req.method === 'GET') return send(200, { data: st.products }); const x = { id: id('prod'), ...q }; st.products.push(x); return send(200, x); }
      if (p === 'prices') {
        if (req.method === 'GET') return send(200, { data: st.prices.filter((x) => x.product === q.product) });
        const x = { id: id('price'), product: q.product, unit_amount: +q.unit_amount, currency: q.currency, recurring: { interval: q.recurring.interval } }; st.prices.push(x); return send(200, x);
      }
      if (p === 'billing_portal/configurations') { if (req.method === 'GET') return send(200, { data: st.configs }); const x = { id: id('bpc'), ...q }; st.configs.push(x); return send(200, x); }
      if ((m = p.match(/^billing_portal\/configurations\/(\w+)$/))) { const x = st.configs.find((c) => c.id === m[1]); Object.assign(x, q); return send(200, x); }
      if ((m = p.match(/^webhook_endpoints\/(\w+)$/))) { const x = st.hooks.find((h) => h.id === m[1]); Object.assign(x, { enabled_events: q.enabled_events }); return send(200, { ...x, secret: undefined }); }
      if (p === 'webhook_endpoints') { if (req.method === 'GET') return send(200, { data: st.hooks }); const x = { id: id('we'), url: q.url, secret: 'whsec_' + n }; st.hooks.push(x); return send(200, x); }
      send(404, { error: { message: `mock: ${req.method} ${p}` } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  return {
    url, st, close: () => server.close(),
    // The customer pays on the Checkout page: Stripe creates the customer and subscription.
    pay(sessionId, { status = 'active' } = {}) {
      const s = st.sessions[sessionId], cus = s.params.customer || id('cus');
      const sub = { id: id('sub'), object: 'subscription', customer: cus, status, cancel_at_period_end: false, metadata: s.params.subscription_data?.metadata || {},
        items: { data: [{ id: id('si'), price: { id: s.params.line_items[0].price }, current_period_end: now() + 30 * 86400 }] } };
      st.subs[sub.id] = sub;
      return { session: { ...s, customer: cus, subscription: sub.id, client_reference_id: s.params.client_reference_id }, sub };
    },
    event(type, object) { return { id: id('evt'), type, data: { object } }; },
  };
}

export function signStripe(payload, secret, t = Math.floor(Date.now() / 1000)) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { body, header: `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` };
}
