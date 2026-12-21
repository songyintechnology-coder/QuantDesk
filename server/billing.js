// Subscriptions through Stripe: Checkout for new subscribers, direct plan changes for existing ones,
// cancellation at the end of the paid period, the Stripe customer portal, and signed webhooks.
// Stripe is the source of truth: every webhook re-reads the subscription from Stripe before changing a plan,
// so events that arrive late or out of order cannot leave a user on the wrong plan.
import crypto from 'node:crypto';

const LIVE = new Set(['active', 'trialing', 'past_due']); // statuses that keep the paid plan
const API = () => (process.env.STRIPE_API_URL || 'https://api.stripe.com/v1').replace(/\/$/, '');

// Stripe takes nested form fields: { items: [{ id, price }] } -> items[0][id]=..&items[0][price]=..
export function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out); else out.append(key, String(v));
  }
  return out;
}

export class Billing {
  constructor({ key, webhookSecret, prices, portalConfig, publicUrl, store, plans, log = console }) {
    Object.assign(this, { key, webhookSecret, prices, portalConfig, store, plans, log });
    this.base = String(publicUrl || '').replace(/\/$/, '');
    this.store.data.stripeEvents ||= [];
  }
  configured(plan) { return !!(this.key && (plan ? this.prices[plan] : Object.values(this.prices).some(Boolean))); }
  planOfPrice(priceId) { return Object.keys(this.prices).find((p) => this.prices[p] && this.prices[p] === priceId) || null; }

  async api(method, path, params) {
    const body = params && method !== 'GET' ? form(params) : undefined;
    const q = params && method === 'GET' ? '?' + form(params) : '';
    const r = await fetch(`${API()}/${path}${q}`, { method, headers: { authorization: `Bearer ${this.key}`, 'stripe-version': '2024-06-20', ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) }, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error?.message || `Stripe error ${r.status}`); e.code = 502; throw e; }
    return j;
  }

  // The user's subscription as Stripe has it now, or null.
  async current(user) {
    if (!user.stripeSub) return null;
    const sub = await this.api('GET', `subscriptions/${user.stripeSub}`);
    this.sync(sub);
    return LIVE.has(sub.status) ? sub : null;
  }

  // Choosing a plan. Returns { checkoutUrl } for a new subscriber, { portalUrl } when a payment needs fixing,
  // or { changed } after changing, cancelling or resuming an existing subscription.
  async choose(user, planId) {
    const sub = await this.current(user);
    if (planId === 'free') {
      if (!sub) { user.plan = 'free'; return { changed: 'free' }; }
      if (!sub.cancel_at_period_end) this.sync(await this.api('POST', `subscriptions/${sub.id}`, { cancel_at_period_end: true }));
      return { changed: 'cancel' };
    }
    if (!this.prices[planId]) { const e = new Error('This plan is not on sale yet'); e.code = 400; throw e; }
    if (!sub) return { checkoutUrl: await this.checkout(user, planId) };
    if (sub.status === 'past_due') return { portalUrl: await this.portal(user) };
    const item = sub.items.data[0];
    if (item.price.id === this.prices[planId]) {
      if (sub.cancel_at_period_end) this.sync(await this.api('POST', `subscriptions/${sub.id}`, { cancel_at_period_end: false }));
      return { changed: 'resume' };
    }
    // Upgrades and downgrades: charge or credit the difference now, so a plan cannot be used for free.
    this.sync(await this.api('POST', `subscriptions/${sub.id}`, { items: [{ id: item.id, price: this.prices[planId] }], proration_behavior: 'always_invoice', cancel_at_period_end: false, metadata: { uid: user.id, plan: planId } }));
    return { changed: planId };
  }

  async checkout(user, planId) {
    const s = await this.api('POST', 'checkout/sessions', {
      mode: 'subscription', line_items: [{ price: this.prices[planId], quantity: 1 }],
      success_url: `${this.base}/?checkout=success#plans`, cancel_url: `${this.base}/?checkout=cancel#plans`,
      client_reference_id: user.id, ...(user.stripeCustomer ? { customer: user.stripeCustomer } : { customer_email: user.email }),
      allow_promotion_codes: true, metadata: { uid: user.id, plan: planId }, subscription_data: { metadata: { uid: user.id, plan: planId } },
    });
    return s.url;
  }

  async portal(user) {
    if (!user.stripeCustomer) { const e = new Error('No billing account yet. Choose a paid plan first.'); e.code = 400; throw e; }
    const s = await this.api('POST', 'billing_portal/sessions', { customer: user.stripeCustomer, return_url: `${this.base}/#plans`, ...(this.portalConfig ? { configuration: this.portalConfig } : {}) });
    return s.url;
  }

  // Apply a subscription object (always one just read from Stripe) to its user.
  sync(sub) {
    const users = this.store.data.users;
    const u = users.find((x) => x.id === sub.metadata?.uid) || users.find((x) => x.stripeSub === sub.id) || users.find((x) => sub.customer && x.stripeCustomer === sub.customer);
    if (!u) { this.log.error?.(`[stripe] no user for subscription ${sub.id}`); return null; }
    const live = LIVE.has(sub.status);
    if (u.stripeSub && u.stripeSub !== sub.id && !live) return u; // an old subscription ending: keep the newer one
    const item = sub.items?.data?.[0], plan = this.planOfPrice(item?.price?.id) || (this.plans[sub.metadata?.plan] ? sub.metadata.plan : null);
    u.stripeCustomer = sub.customer || u.stripeCustomer; u.stripeSub = sub.id;
    u.plan = live && plan ? plan : 'free';
    const end = sub.current_period_end ?? item?.current_period_end;
    u.billing = { provider: 'stripe', status: sub.status, plan: plan || null, periodEnd: end ? end * 1000 : null, cancelAtPeriodEnd: !!sub.cancel_at_period_end, updatedAt: Date.now() };
    this.store.save();
    return u;
  }

  // Stripe-Signature: t=timestamp,v1=hmac[,v1=hmac...] over "timestamp.rawbody"; reject anything older than 5 minutes.
  verify(raw, header) {
    if (!this.webhookSecret) return false;
    let t = null; const sigs = [];
    for (const kv of String(header || '').split(',')) { const [k, v] = kv.split('='); if (k === 't') t = v; if (k === 'v1' && v) sigs.push(v); }
    if (!t || !sigs.length || Math.abs(Date.now() / 1000 - +t) > 300) return false;
    const exp = Buffer.from(crypto.createHmac('sha256', this.webhookSecret).update(`${t}.${raw}`).digest('hex'));
    return sigs.some((s) => s.length === exp.length && crypto.timingSafeEqual(exp, Buffer.from(s)));
  }

  async handle(ev) {
    const seen = this.store.data.stripeEvents;
    if (seen.includes(ev.id)) return { duplicate: true };
    const o = ev.data?.object || {};
    let subId = null;
    if (ev.type === 'checkout.session.completed' && o.mode === 'subscription') {
      const u = this.store.data.users.find((x) => x.id === o.client_reference_id);
      if (u && o.customer) u.stripeCustomer = o.customer;
      subId = o.subscription;
    } else if (ev.type.startsWith('customer.subscription.')) subId = o.id;
    else if (ev.type === 'invoice.paid' || ev.type === 'invoice.payment_failed') subId = o.subscription || o.parent?.subscription_details?.subscription;
    if (subId) this.sync(await this.api('GET', `subscriptions/${subId}`)); // re-read: events can arrive out of order
    seen.push(ev.id); if (seen.length > 1000) seen.splice(0, seen.length - 1000);
    this.store.save();
    return { received: true };
  }
}
