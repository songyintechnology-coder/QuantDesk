# QuantDesk

An automated analysis and trading platform for stocks, crypto and options, sold by subscription.

- **Live dashboard**: animated ticker tape, live candlestick chart, market heatmap, fear and greed gauge, news feed with sentiment, automation log.
- **Multi-factor analysis**: every asset is scored 0–100 on technicals (trend, MACD, RSI, momentum, Bollinger), fundamentals (PEG, growth, margins, leverage; on-chain metrics for crypto), news sentiment and volume (relative volume, OBV divergence, up/down volume). These are blended into a composite score, a signal and an ATR-based trade plan.
- **Trading signals**: a live feed of buy and sell signals. They fire when any of the 6 strategies, or a golden/death cross, flips direction on an asset and holds for 3 consecutive checks. Each signal has an entry, a 2-ATR stop, a 3.5-ATR target and a confidence score (the composite score, adjusted for volume and stretched RSI). It is tracked until it hits its target, hits its stop, reverses or expires after 10 sessions, and win rates are shown per trigger. Alerts come as in-app pop-ups or desktop notifications, filtered by watchlist and minimum confidence; the server can also post to Slack, Discord or any webhook (`SIGNAL_WEBHOOK_URL`). Pro and Elite get signals in real time; Starter sees them 15 minutes late.
- **Daily opportunities**: an automatic scan at every session open and at a fixed time each day ranks long, short and options ideas (debit or credit spreads chosen by IV rank).
- **Options** (Markets › Options tab): Black-Scholes chains with greeks and skew, a volatility smile, IV rank and unusual activity across all underlyings.
- **Backtest**: bar-by-bar engine (next-bar execution, fees, slippage, ATR stops and targets, shorts) with Sharpe, Sortino, drawdown, profit factor, an equity curve against buy-and-hold, and trade markers.
- **Strategy research centre**: a grid optimiser with in-sample and out-of-sample split, a robustness score and a parameter heatmap; a strategy × asset matrix; Monte Carlo stress tests; and a strategy library.
- **Your own bot code**: paste Python, test it on history, run it as a bot in a sandbox (Pro and Elite).
- **Run now**: on Daily opportunities and on each asset's trade plan, one click (after a confirmation) starts a demo bot that buys at once and sells at the plan's stop or target, then stops.
- **Trading bots**: bots with risk-based position sizing, trailing stops, take-profit targets and cooldowns. They trade demo money or the subscriber's own broker account (Alpaca, Tiger Brokers or Binance, connected with their API key). They run 24/7 on the server and are restored after a restart.
- **Signal bots**: set a bot to *Trading signals* instead of strategy rules. It buys new buy signals on its symbols that meet a minimum confidence, optionally only from chosen triggers. It uses each signal's own stop and target, and sells when either is hit, when the signal closes, or when a qualifying sell signal fires (long only). Pro plan and above.
- **Subscriptions**: Starter, Pro and Elite plans with feature gating, accounts (scrypt and HMAC tokens) and Stripe Checkout with webhooks.

## Run on your own computer

1. Install **Node.js 20 or newer** (the LTS version from nodejs.org). Optional: Python 3 for Python signals.
2. Unzip QuantDesk and double-click the start file for your computer:
   - Mac: `start-mac.command` (the first time, right-click it and choose **Open**, because it was downloaded)
   - Windows: `start-windows.bat` (if SmartScreen warns, choose **More info**, then **Run anyway**)
   - Linux: `start-linux.sh`
3. Your browser opens **http://localhost:3000**. Create an account, then on **Plans** pick a plan: without Stripe, billing is a demo and activates at once.
4. Open **Brokers & API** and connect a **paper or testnet** account.

Keep the window open while you use QuantDesk: closing it, or your computer sleeping, stops the bots. Your accounts, bots and encrypted broker keys are kept in the `data` folder; keep it private and back it up.

By default QuantDesk only answers on your own computer (`HOST=127.0.0.1`), so nobody else on your network can reach it. To change settings, copy `.env.example` to `.env` and edit it.

From a terminal:

```bash
npm start            # http://localhost:3000  (Node 20+, no dependencies)
npm test
```

With no keys it runs on a **simulated market feed**: realistic prices, regimes, volume and news, clearly labelled in the UI. The same dashboard also works as a static page: with no server, `public/` runs the engine in the browser in a preview mode.

## Go real

1. **Market data**: set `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY`. Daily history, quotes (polled every 5s) and news replace the simulation for stocks and crypto. Bots decide on these prices, so connect real data before anyone trades a broker account.
2. **Broker trading**: subscribers connect their own broker (see below). Real-money accounts also need `LIVE_TRADING=enabled` on the server. **Test on paper first.**
3. **Billing**: connect Stripe (see "Payments with Stripe"). Without Stripe, upgrades activate instantly (demo billing) unless `DEMO_BILLING=off`.

See `.env.example` for every setting.

## Payments with Stripe

Subscribers pay on Stripe's own checkout page; QuantDesk never sees card numbers. Once set up:
- **Choose a plan** opens Stripe Checkout (cards, Apple Pay, Google Pay, promotion codes). The plan switches when Stripe confirms the payment, usually within seconds.
- **Switch** between Pro and Elite changes the existing subscription: the difference is charged (or credited) at once, never a second subscription.
- **Downgrade to Starter** cancels at the end of the paid period; the plan stays until then and can be resumed.
- **Manage billing** opens Stripe's customer portal: update the card, download invoices, switch or cancel.
- A failed renewal keeps the plan while Stripe retries and shows "Payment failed, update card". If Stripe gives up, the account moves to Starter.

**Set it up (about 10 minutes):**
1. Create a Stripe account at stripe.com and stay in **test mode** at first.
2. Copy the secret key (Developers > API keys, `sk_test_...`) into `.env` as `STRIPE_SECRET_KEY`. Set `PUBLIC_URL=https://your-domain.com` (or `DOMAIN` with Docker).
3. Run the setup script. It creates the Pro ($49) and Elite ($149) monthly prices, the customer portal and the webhook, and prints the lines for `.env`:
   ```bash
   node scripts/stripe-setup.mjs
   ```
   With Docker: `docker compose run --rm app node scripts/stripe-setup.mjs`. Running it again is safe; it reuses what exists. Other currency: `STRIPE_CURRENCY=eur`.
4. Paste the printed lines into `.env` and restart (`docker compose up -d`).
5. Test with card `4242 4242 4242 4242`, any future date and any CVC. Try `4000 0000 0000 0341` for a card that fails on renewal.
6. When it all works: repeat steps 2 to 4 with the **live** key (`sk_live_...`). Test and live mode have separate prices and webhooks.

On your own computer, without a public https address, Stripe cannot reach the webhook: use the Stripe CLI, `stripe listen --forward-to localhost:3000/api/stripe/webhook`, and put the `whsec_...` it prints in `STRIPE_WEBHOOK_SECRET`.

In the Stripe dashboard, also consider: Settings > Tax (Stripe Tax collects sales tax/VAT), Settings > Billing > Subscriptions (retry schedule and failed-payment emails), and your business details and logo (Settings > Branding).

## Go live on Render (no server or domain needed)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/songyintechnology-coder/QuantDesk)

Render builds the Dockerfile, serves the site over HTTPS at `https://<name>.onrender.com`, and redeploys every time `main` changes. `render.yaml` in this repository sets everything up.

1. Sign in at [render.com](https://render.com) with GitHub and allow it to read the QuantDesk repository.
2. **New → Blueprint**, pick the repository, then **Apply**. It creates the `quantdesk` web service (Starter plan, about $7 a month) with a 1 GB disk for accounts and bots. `APP_SECRET` and `BROKER_KEY` are generated for you; keep them.
3. When it asks for the variables marked `sync: false`, fill in what you have now and leave the rest empty (you can add them later under the service's **Environment** tab; saving redeploys):
   - `OWNER_EMAILS`: your Google email. After you **sign in with Google**, that account has every feature without paying. (An account made with only a password never gets this.)
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: see "Sign in with Google"; the redirect URI is `https://<name>.onrender.com/api/auth/google/callback`.
   - `ALPACA_KEY_ID` / `ALPACA_SECRET_KEY`: real market prices (otherwise the simulated feed, labelled as such).
4. **Stripe**: add `STRIPE_SECRET_KEY` in the Environment tab, then open the service's **Shell** tab and run `node scripts/stripe-setup.mjs`. It creates the products, prices, billing portal and webhook for your onrender.com address and prints the other `STRIPE_*` lines: add them in the Environment tab.
5. Open the site and check `https://<name>.onrender.com/api/health`.

Until Stripe is connected, paid plans show "Payments are not set up yet" (`DEMO_BILLING` is off). Users' bot code runs in the sandbox as the `nobody` user. Keep one instance: data lives in one file on the disk. Render backs up the disk daily; you can also download `/app/data` from the Shell.

## Put it online (public website)

QuantDesk ships with a Docker setup for a public server: the app plus [Caddy](https://caddyserver.com), which gets and renews a free HTTPS certificate for your domain.

**You need:** a Linux server (Ubuntu or Debian, a VPS from any provider such as DigitalOcean, Hetzner, Linode, Vultr or AWS Lightsail) with at least 1 CPU and 1 GB RAM, ports 80 and 443 open, and a public IP address. A domain name is optional.

**One command.** Log in to the server (`ssh root@your-server-ip`), then:

```bash
git clone https://github.com/songyintechnology-coder/quantdesk.git
cd quantdesk
sudo ./scripts/install-server.sh --owner your-google-email@gmail.com
```

It installs Docker if needed, creates `.env` with fresh `APP_SECRET` and `BROKER_KEY`, turns demo billing off, opens ports 80 and 443 if the `ufw` firewall is on, builds and starts QuantDesk with Caddy, and prints the address. With no domain the address is `https://<your-ip-with-dashes>.sslip.io` (for example `https://203-0-113-7.sslip.io`): [sslip.io](https://sslip.io) is a free name that points at your IP, so Caddy can still get a real HTTPS certificate. `--owner` is optional and sets `OWNER_EMAILS`.

**Later, with a domain:** add an `A` record for it (and for `www`) pointing at the server's IP, then run `sudo ./scripts/install-server.sh --domain your-domain.com`. Update the Google redirect URI and Stripe webhook to the new address (run `docker compose exec app node scripts/stripe-setup.mjs` again).

**Updating:** `cd quantdesk && git pull && sudo ./scripts/install-server.sh`. It keeps `.env` and the data.

**By hand instead:** install Docker (`curl -fsSL https://get.docker.com | sh`), `cp .env.example .env`, set `DOMAIN` and the rest (below), then `docker compose up -d --build`. Check the logs with `docker compose logs -f app`.

**What goes in `.env`** (the install script sets the first three):
- `DOMAIN=your-domain.com` (Compose sets `PUBLIC_URL`, `HOST` and `TRUST_PROXY` from it).
- `APP_SECRET` and `BROKER_KEY`: long random strings (`openssl rand -hex 32`). Keep them; changing `BROKER_KEY` makes stored broker keys unreadable.
- **Billing:** with no Stripe keys, anyone can switch to a paid plan for free (demo billing). Connect Stripe (see "Payments with Stripe"), or set `DEMO_BILLING=off` until payments are ready.
- **Market data:** set `ALPACA_KEY_ID`/`ALPACA_SECRET_KEY` for real prices; otherwise the site shows the simulated feed, labelled as such.
- Google sign-in: add `https://your-domain.com/api/auth/google/callback` as the redirect URI (see "Sign in with Google").
- **Stripe:** put `STRIPE_SECRET_KEY` in `.env`, run `docker compose up -d`, then `docker compose exec app node scripts/stripe-setup.mjs` and paste the lines it prints into `.env`; `docker compose up -d` again.
- Keep `LIVE_TRADING=off` until you have run paper accounts for a while.

**Data and backups:** accounts, bots and broker connections live in the `qd-data` volume and survive updates and restarts. Back it up: `docker compose cp app:/app/data ./backup-$(date +%F)`.

**What the setup does for safety:** HTTPS with automatic certificates and HTTP-to-HTTPS redirects; security headers (content security policy, HSTS, no framing); limits on sign-in attempts (10 per account and 30 per network every 15 minutes), new accounts (5 per network per hour), code tests and live connections; a read-only container that keeps only the needed root permissions, so users' bot code runs as the unprivileged `nobody` user. Docker blocks the sandbox's extra network namespace, so inside Docker the sandbox's network block comes from Python's audit hook (sockets cannot be opened) rather than the operating system.

**Hosting platforms instead of a VPS:** for Render, see "Go live on Render" above. Any other service that runs a Dockerfile works too (Railway, Fly.io). Give it a persistent disk mounted at `/app/data`, set `PUBLIC_URL=https://your-domain` and the variables above, and let the platform handle HTTPS (skip Caddy). Use a single instance: data is stored in one file.

## Sign in with Google

The sign-in dialog has **Continue with Google**. To turn it on:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project (or pick one), then open **APIs & Services → OAuth consent screen**. Choose **External**, and fill in the app name and your email.
2. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**. Choose **Web application**.
3. Under **Authorized redirect URIs**, add `PUBLIC_URL` followed by `/api/auth/google/callback`:
   - on your own computer: `http://localhost:3000/api/auth/google/callback`
   - on a server: `https://your-domain.com/api/auth/google/callback` (and set `PUBLIC_URL=https://your-domain.com`)
4. Copy the client ID and client secret into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then restart QuantDesk.

Open QuantDesk at the same address as `PUBLIC_URL` (for example `localhost`, not `127.0.0.1`), or the sign-in is refused as coming from another browser.

How it works: the server uses Google's authorization code flow with PKCE. A random state value is tied to the browser by a short-lived HttpOnly cookie, which stops someone else's sign-in being slipped into your browser. The ID token comes straight from Google's token endpoint, and its issuer, audience, expiry, nonce and verified email are checked. A Google account whose verified email matches an existing account is linked to it, and both ways of signing in keep working. Otherwise a new Starter account is created.


Subscribers connect their own broker account in the **Brokers & API** section of the **Bots & brokers** page, and their bots place orders there. The same section holds their API keys for the Python client.

| Broker | Trades | Accounts |
| --- | --- | --- |
| Alpaca | US stocks, crypto | Paper; live (real money) |
| Tiger Brokers | US stocks | Paper; live (real money) |
| Binance | Spot crypto against USDT | Spot testnet; Binance.com and Binance.US (real money) |

- **Plans**: Pro can connect paper and testnet accounts and run 2 broker bots. Elite can also connect real-money accounts and run 5. Real-money accounts only work when the server has `LIVE_TRADING=enabled`. Even then, a bot can only trade symbols that have real market data, and the user must tick a confirmation.
- **Keys**: a key is tested against the broker before it is saved. It is then encrypted with AES-256-GCM (`BROKER_KEY`, or the app secret by default) and is never sent back to the browser. Only a short hint such as `PKTE…ABCD` is shown. Broker connections can only be managed from a signed-in website session; Python API keys cannot reach them. Each provider's host is fixed, so users cannot point the server at their own URL.
- **Each bot is a sub-account**: it spends at most its capital, never more than the account's buying power, and each order is capped by the connection's maximum (at most `MAX_ORDER_USD`). It only sells what it bought itself, so holdings already in the account are never touched. If a position shrinks outside the bot, the bot adjusts and logs it. Leftovers too small to sell (from lot-size rounding or fees paid in the coin) are dropped from tracking.
- **Safety stops**: after 5 broker errors in a row (for example a revoked key), the bot stops and logs why. A connection cannot be removed while bots use it. If the stored keys cannot be read after a restart (for example because `BROKER_KEY` changed), its bots stay stopped until the user reconnects.
- **Orders**: market orders. Alpaca orders are polled until filled. A stock order placed while the market is closed is cancelled instead of being left open, so the bot's records always match the account.
- **Tiger Brokers** uses Tiger Open API. The user enters their Tiger ID, account number and RSA private key from Tiger's developer portal; QuantDesk signs each request with it (SHA1withRSA, as in Tiger's SDKs). Paper and live accounts share one gateway, so QuantDesk asks Tiger for the account type and refuses a "paper" connection that is really a live account.
- Tell users to create keys that can trade but **cannot withdraw**, and on Binance to restrict them to the server's IP address.

Adding another broker means adding an `account()` / `order()` adapter in `server/brokers.js`. Interactive Brokers and MetaTrader need a local gateway, so they are not included.

The Alpaca, Binance and Tiger adapters are tested against mock servers that check keys and signatures the way the real APIs do (`test/mock-brokers.js`). Before going live, connect a real paper or testnet account of each broker you offer and watch a bot trade on it.

## Python signals

Write your own signals in Python. Each `.py` file in `signals/` that defines `signal()` becomes a trigger. Its signals appear in the live feed, alerts, track record and signal bots, and the server runs and scores them like the built-in ones.

```python
# signals/my_signal.py
NAME = "My breakout"                 # optional
SYMBOLS = ["AAPL", "BTC"]           # optional: default is every symbol
from _ta import closes, highest

def signal(candles, info):           # candles: [{"t","o","h","l","c","v"}, ...] oldest first; info: symbol, type, name, sector
    c = closes(candles)
    return "buy" if c[-1] > highest(c[:-1], 20)[-1] else None   # or 1 / -1 / 0, "sell", None
```

- A new signal fires when the value changes direction. It then has to pass the usual confirmation checks (trend, volume, momentum), which also set its confidence, stop and target.
- Files reload automatically when saved. A plugin that raises an error or runs longer than `PY_SIGNAL_BUDGET_S` seconds is skipped for that symbol, and the error appears in the activity log.
- Files starting with `_` are helpers, not signals (see `signals/_ta.py`). `signals/momentum_rsi.py` documents the full contract.
- Settings: `SIGNALS_DIR`, `PYTHON_BIN`, `PYTHON_SIGNALS=off`, `PY_SIGNAL_BUDGET_S`. You need Python 3.8+ and no packages. Plugins can `import numpy` or `pandas` if you install them.
- **Plugins run with the server's permissions.** Only put code you trust in `signals/`. Never load files that subscribers upload.

## Your own bot code (Python)

Subscribers (Pro and Elite) can paste their own Python into **Bots & brokers → New bot → Code(Python)**, test it on an asset's history with **Test on history**, and run it as a demo or broker bot. The form has templates (moving average crossover, RSI dip buyer, breakout with trailing stop) and a reference under "What your code receives and can use".

```python
NAME = "SMA crossover"            # labels the bot

def decide(candles, position, info):
    fast, slow = ta.sma(candles.close, 10), ta.sma(candles.close, 30)
    if position is None and ta.crossover(fast, slow):
        return {"action": "buy", "stop": candles[-1].close * 0.95}
    if position and ta.crossunder(fast, slow):
        return "sell"
    return None
```

- `candles`: bars, oldest first (`candles[-1].close`, `candles.close` as a list, `.open .high .low .volume .time`). `position`: `None` or `{"qty", "avg", "stop", "target"}`. `info`: `symbol, name, type, cash, equity` and `state`, a dict kept between runs.
- Return `"buy"`, `"sell"`, `None`, or `{"action", "stop", "target", "size"}`. Without a stop or target the bot uses its ATR stop and take profit; without `size` it sizes by risk per trade. Or define `signal(candles)` returning a number (above 0 buys, below 0 sells). Long only.
- Helpers: `ta.sma ema rsi atr macd bollinger stdev highest lowest roc crossover crossunder`. Modules: `math statistics random datetime collections itertools functools json re heapq bisect decimal fractions operator string cmath time`. `print()` goes to the test results and the bot's event log.
- The code runs every few seconds per symbol, in the background, so a slow bot never holds up the market feed. Code errors are logged once; 20 in a row stop the bot.

**Sandbox.** Each run is a fresh `python3 -I -S` process (server/sandbox_runner.py, started by server/sandbox.js) with:
- an empty environment and a throwaway working directory;
- no network (Linux `unshare -rn`) and the `nobody` user when the server runs as root, where the machine allows it (the server log says which: `bot code sandbox ready (...)`);
- limits: CPU time, memory, no file writes, no new processes;
- inside Python, an audit hook that cannot be removed and refuses files, sockets, subprocesses, new imports and frame or code-object tricks.

The tests in `test/usercode.test.js` try the common escapes. This is defence in depth, not a guarantee: for a public server where strangers paste code, also run QuantDesk in a container with no access to anything else (for example Docker with `--network` limited to what the app needs, a read-only filesystem apart from `data/`, and a non-root user). Set `USER_CODE=off` to turn the feature off. Windows has no `unshare` or resource limits, so there only the in-Python layer applies.

## Python client for subscribers

Pro and Elite subscribers create an API key on the Trading signals page. The key is shown once, and only its hash is stored. They then use the client in `clients/python` (no dependencies):

```bash
pip install ./clients/python
```

```python
from quantdesk import Client
qd = Client(api_key="qd_...", base_url="https://your-host")
for s in qd.signals(active=True, min_confidence=70): print(s)
for s in qd.stream_signals(min_confidence=65):        # live, reconnects automatically
    print("NEW", s.symbol, s.side, s.entry, s.stop, s.target)
```

The same key works on the HTTP API as an `x-api-key` header, a `Bearer` token or `?token=`. See `clients/python/README.md` and its `examples/`.

## Layout

```
server/index.js      HTTP API, SSE stream, scheduler, plans
server/billing.js    Stripe subscriptions: checkout, plan changes, portal, webhooks
scripts/stripe-setup.mjs  creates Stripe prices, portal and webhook
scripts/install-server.sh  one-command install on your own server (Docker + HTTPS)
render.yaml          Render blueprint (go live at <name>.onrender.com)
server/auth.js       plans, password hashing, tokens
server/alpaca.js     real market data feed
server/brokers.js    users' broker connections: encryption, Alpaca and Binance adapters, sub-account broker
server/store.js      JSON file persistence (data/db.json)
public/js/engine/    shared engine (runs in Node and the browser)
  market.js          feed, universe, news + sentiment
  indicators.js      SMA, EMA, RSI, MACD, Bollinger, ATR, OBV...
  analysis.js        factor scoring, opportunity scan, unusual options
  options.js         Black-Scholes chain, IV rank
  strategies.js      6 strategies
  backtest.js        backtester + metrics
  research.js        optimiser, matrix, Monte Carlo
  signals.js         live signal detection, outcome tracking
  bot.js             bots + paper broker
  platform.js        orchestration + events
server/python.js     runs Python signal plugins (server/py_runner.py)
server/sandbox.js    runs users' pasted bot code in server/sandbox_runner.py
signals/             your Python signals
clients/python/      pip-installable Python client
public/js/app.js     dashboard UI (hash routes)
public/js/charts.js  canvas charts
```

## Before charging customers

- Real-money trading on behalf of subscribers carries the most risk. Run every connected broker on paper or testnet first, watch the bot logs, and keep `MAX_ORDER_USD` low at the start.

- Swap the JSON store for a database and run behind HTTPS.
- Licence a market data feed that permits redistribution to subscribers (most exchange data needs this).
- Get legal advice: selling signals or automated trading may need registration (for example as an investment adviser) where you operate. Keep the "not investment advice" notice.
- Fundamentals in `market.js` are static samples. Connect a fundamentals API for real figures.
