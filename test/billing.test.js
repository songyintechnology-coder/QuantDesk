// Stripe subscriptions end to end: the real server talks to a mock Stripe API and receives signed webhooks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockStripe, signStripe } from './mock-stripe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WH = 'whsec_test_secret';

async function startServer(mock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-bill-')), port = 4100 + Math.floor(Math.random() * 800);
  const env = { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, PUBLIC_URL: 'https://quant.example', USER_CODE: 'off', PYTHON_SIGNALS: 'off',
    STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_WEBHOOK_SECRET: WH, STRIPE_PRICE_PRO: 'price_pro', STRIPE_PRICE_ELITE: 'price_elite', STRIPE_API_URL: mock.url, STRIPE_PORTAL_CONFIG: 'bpc_test' };
  const p = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}/api/`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + 'health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const call = async (method, p2, body, token, headers = {}) => {
    const r = await fetch(base + p2, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { call, log: () => log, stop: () => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('Stripe subscription lifecycle', async () => {
  const mock = await startMockStripe(), srv = await startServer(mock);
  const { call } = srv;
  const hook = async (ev, { secret = WH, t } = {}) => { const s = signStripe(ev, secret, t); return call('POST', 'stripe/webhook', s.body, null, { 'stripe-signature': s.header }); };
  const me = async (t) => (await call('GET', 'me', undefined, t)).body.user;
  try {
    const reg = await call('POST', 'auth/register', { email: 'payer@example.test', password: 'secret-pass-1' }), t = reg.body.token;

    // New subscriber goes to Stripe Checkout; nothing changes until Stripe confirms payment.
    const c = await call('POST', 'subscribe', { plan: 'pro' }, t);
    assert.match(c.body.checkoutUrl, /^https:\/\/checkout\.stripe\.test\//);
    const sess = Object.values(mock.st.sessions).at(-1);
    assert.equal(sess.params.client_reference_id, reg.body.user.id);
    assert.equal(sess.params.customer_email, 'payer@example.test');
    assert.equal(sess.params.success_url, 'https://quant.example/?checkout=success#plans');
    assert.equal(sess.params.subscription_data.metadata.uid, reg.body.user.id);
    assert.equal((await me(t)).plan, 'free');

    // Payment: signed webhook activates Pro.
    const { session, sub } = mock.pay(sess.id);
    const ev = mock.event('checkout.session.completed', session);
    assert.equal((await hook(ev)).status, 200);
    let u = await me(t);
    assert.equal(u.plan, 'pro'); assert.equal(u.billing.status, 'active'); assert.ok(u.billing.periodEnd > Date.now());

    // Forged, stale and replayed webhooks change nothing.
    assert.equal((await hook(mock.event('customer.subscription.deleted', sub), { secret: 'whsec_wrong' })).status, 400);
    assert.equal((await hook(mock.event('customer.subscription.deleted', sub), { t: Math.floor(Date.now() / 1000) - 600 })).status, 400);
    assert.equal((await call('POST', 'stripe/webhook', JSON.stringify(ev))).status, 400);
    assert.deepEqual((await hook(ev)).body, { duplicate: true });

    // Upgrade changes the existing subscription (charged now), never a second subscription.
    const sessions = Object.keys(mock.st.sessions).length;
    const up = await call('POST', 'subscribe', { plan: 'elite' }, t);
    assert.equal(up.body.changed, 'elite'); assert.equal(up.body.user.plan, 'elite');
    assert.equal(mock.st.subs[sub.id].items.data[0].price.id, 'price_elite');
    assert.equal(mock.st.subs[sub.id].lastProration, 'always_invoice');
    assert.equal(Object.keys(mock.st.sessions).length, sessions);

    // Customer portal, and API keys cannot touch billing.
    const portal = await call('POST', 'billing/portal', {}, t);
    assert.equal(portal.body.url, `https://billing.stripe.test/p/${sub.customer}`);
    const key = (await call('POST', 'keys', { name: 'bot' }, t)).body.key;
    assert.equal((await call('POST', 'subscribe', { plan: 'free' }, key)).status, 403);

    // Downgrading to Starter cancels at the end of the paid period; choosing the plan again resumes it.
    const down = await call('POST', 'subscribe', { plan: 'free' }, t);
    assert.equal(down.body.changed, 'cancel'); assert.equal(mock.st.subs[sub.id].cancel_at_period_end, true);
    u = await me(t); assert.equal(u.plan, 'elite'); assert.equal(u.billing.cancelAtPeriodEnd, true);
    assert.equal((await call('POST', 'subscribe', { plan: 'elite' }, t)).body.changed, 'resume');
    assert.equal((await me(t)).billing.cancelAtPeriodEnd, false);

    // A failed renewal keeps the plan while Stripe retries; changing plan sends the user to fix the card.
    mock.st.subs[sub.id].status = 'past_due';
    assert.equal((await hook(mock.event('invoice.payment_failed', { subscription: sub.id }))).status, 200);
    u = await me(t); assert.equal(u.plan, 'elite'); assert.equal(u.billing.status, 'past_due');
    assert.match((await call('POST', 'subscribe', { plan: 'pro' }, t)).body.portalUrl, /billing\.stripe\.test/);

    // Subscription ends: back to Starter. A late "updated" event still showing it active cannot undo that.
    mock.st.subs[sub.id].status = 'canceled';
    await hook(mock.event('customer.subscription.deleted', { ...sub, status: 'canceled' }));
    assert.equal((await me(t)).plan, 'free');
    await hook(mock.event('customer.subscription.updated', { ...sub, status: 'active' }));
    assert.equal((await me(t)).plan, 'free');

    // Coming back later reuses the same Stripe customer.
    await call('POST', 'subscribe', { plan: 'pro' }, t);
    const again = Object.values(mock.st.sessions).at(-1).params;
    assert.equal(again.customer, sub.customer); assert.equal(again.customer_email, undefined);

    // Webhook bodies with non-ASCII text (names, addresses) verify correctly.
    const ev2 = mock.event('customer.subscription.updated', { ...sub, description: 'Zoë · 株式会社 '.repeat(4000) });
    assert.equal((await hook(ev2)).status, 200);
  } finally { srv.stop(); mock.close(); }
});

test('stripe-setup script creates products, prices, portal and webhook once', async () => {
  const mock = await startMockStripe();
  try {
    const env = { PATH: process.env.PATH, STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_API_URL: mock.url, PUBLIC_URL: 'https://quant.example' };
    const run = () => new Promise((ok, bad) => { const p = spawn(process.execPath, ['scripts/stripe-setup.mjs'], { cwd: ROOT, env }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (c) => (c ? bad(new Error(o)) : ok(o))); });
    const first = await run();
    assert.match(first, /STRIPE_PRICE_PRO=price_\d+/); assert.match(first, /STRIPE_PRICE_ELITE=price_\d+/);
    assert.match(first, /STRIPE_PORTAL_CONFIG=bpc_\d+/); assert.match(first, /STRIPE_WEBHOOK_SECRET=whsec_\d+/);
    assert.equal(mock.st.hooks[0].url, 'https://quant.example/api/stripe/webhook');
    assert.deepEqual(mock.st.prices.map((p) => p.unit_amount), [4900, 14900]);
    const second = await run();
    assert.equal(mock.st.products.length, 2); assert.equal(mock.st.prices.length, 2); assert.equal(mock.st.hooks.length, 1); assert.equal(mock.st.configs.length, 1);
    assert.match(second, /Webhook already exists/);
  } finally { mock.close(); }
});
