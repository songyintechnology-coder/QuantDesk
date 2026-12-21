// One-time Stripe setup for QuantDesk. Creates (or finds) the Pro and Elite products with monthly prices,
// a customer portal configuration, and the webhook endpoint, then prints the lines to add to .env.
// Safe to run again: it reuses what already exists.
//
//   node scripts/stripe-setup.mjs                         (reads STRIPE_SECRET_KEY and PUBLIC_URL from .env)
//   docker compose run --rm app node scripts/stripe-setup.mjs
import '../server/env.js';
import { PLANS } from '../server/auth.js';
import { form } from '../server/billing.js';

const KEY = process.env.STRIPE_SECRET_KEY;
const API = (process.env.STRIPE_API_URL || 'https://api.stripe.com/v1').replace(/\/$/, '');
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : '')).replace(/\/$/, '');
const CURRENCY = (process.env.STRIPE_CURRENCY || 'usd').toLowerCase();
const EVENTS = ['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'];

if (!KEY) { console.error('Set STRIPE_SECRET_KEY in .env first (Stripe dashboard > Developers > API keys).'); process.exit(1); }
const mode = KEY.startsWith('sk_live') || KEY.startsWith('rk_live') ? 'LIVE' : 'test';

async function api(method, path, params) {
  const body = params && method !== 'GET' ? form(params) : undefined;
  const r = await fetch(`${API}/${path}${params && method === 'GET' ? '?' + form(params) : ''}`, { method, headers: { authorization: `Bearer ${KEY}`, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${j.error?.message || r.status}`);
  return j;
}

console.log(`Stripe ${mode} mode\n`);
const out = {}, products = [];
const existing = (await api('GET', 'products', { active: true, limit: 100 })).data;
for (const plan of Object.values(PLANS).filter((p) => p.price > 0)) {
  let product = existing.find((p) => p.metadata?.quantdesk_plan === plan.id);
  if (!product) product = await api('POST', 'products', { name: `QuantDesk ${plan.name}`, description: plan.blurb, metadata: { quantdesk_plan: plan.id } });
  const prices = (await api('GET', 'prices', { product: product.id, active: true, limit: 100 })).data;
  let price = prices.find((p) => p.unit_amount === plan.price * 100 && p.currency === CURRENCY && p.recurring?.interval === 'month');
  if (!price) price = await api('POST', 'prices', { product: product.id, unit_amount: plan.price * 100, currency: CURRENCY, recurring: { interval: 'month' }, lookup_key: `quantdesk_${plan.id}_monthly_${CURRENCY}`, transfer_lookup_key: true });
  console.log(`  ${plan.name}: ${product.id}, ${(plan.price).toFixed(2)} ${CURRENCY.toUpperCase()}/month = ${price.id}`);
  out[`STRIPE_PRICE_${plan.id.toUpperCase()}`] = price.id;
  products.push({ product: product.id, prices: [price.id] });
}

// Customer portal: update card, see invoices, switch between Pro and Elite, cancel at the end of the period.
const portalCfg = {
  business_profile: { headline: 'Manage your QuantDesk subscription' },
  features: {
    invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: ['email', 'address', 'tax_id'] },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    subscription_update: { enabled: true, default_allowed_updates: ['price'], proration_behavior: 'always_invoice', products },
  },
  metadata: { quantdesk: '1' },
};
const oldPortal = (await api('GET', 'billing_portal/configurations', { limit: 100 })).data.find((c) => c.metadata?.quantdesk === '1' && c.active !== false);
const portal = oldPortal ? await api('POST', `billing_portal/configurations/${oldPortal.id}`, portalCfg) : await api('POST', 'billing_portal/configurations', portalCfg);
out.STRIPE_PORTAL_CONFIG = portal.id;
console.log(`  Customer portal: ${portal.id}`);

if (PUBLIC_URL.startsWith('https://')) {
  const url = `${PUBLIC_URL}/api/stripe/webhook`;
  const hooks = (await api('GET', 'webhook_endpoints', { limit: 100 })).data;
  const hook = hooks.find((h) => h.url === url);
  if (hook) {
    await api('POST', `webhook_endpoints/${hook.id}`, { enabled_events: EVENTS });
    console.log(`  Webhook already exists for ${url} (${hook.id}). Its signing secret is shown once at creation: copy it from the Stripe dashboard (Developers > Webhooks) if .env does not have it.`);
  } else {
    const h = await api('POST', 'webhook_endpoints', { url, enabled_events: EVENTS, description: 'QuantDesk subscriptions' });
    out.STRIPE_WEBHOOK_SECRET = h.secret;
    console.log(`  Webhook: ${url} (${h.id})`);
  }
} else {
  console.log('  Webhook: skipped, PUBLIC_URL (or DOMAIN) is not https yet. For local testing use the Stripe CLI:');
  console.log('    stripe listen --forward-to localhost:3000/api/stripe/webhook   (it prints a whsec_ secret)');
}

console.log('\nAdd these lines to .env, then restart QuantDesk (docker compose up -d):\n');
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
