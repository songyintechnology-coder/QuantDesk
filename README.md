# QuantDesk

Trading and market-analysis dashboard (stocks, crypto, options) with live signals, daily opportunity scans,
backtesting, a research centre and demo trading bots, plus the API server it talks to.

## Run it

```bash
node server/index.js        # Node 20+, no npm install needed
# open http://localhost:8080
```

The page calls `api/health` on load. When the server answers, it runs in **server mode** (accounts, plans,
API keys, saved bots, broker connections). Opened without the server, it falls back to the same engine
running in the browser (preview mode).

| Variable | Default | What it does |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Where the server listens |
| `QD_SECRET` | random, saved to `data/secret` | Signs sign-in tokens and encrypts broker keys. Set it in production and keep it stable. |
| `QD_DATA_DIR` | `./data` | Users, keys, bots and broker connections (`db.json`) |
| `QD_REAL_MONEY` | off | Set to `1` to allow connecting real-money broker accounts (Elite plan) |
| `QD_MAX_ORDER_USD` | `25000` | Cap on the per-order limit users can set |
| `QD_TICK_MS` | `1500` | Market engine tick interval |

## Test

```bash
npm test     # starts the server on a spare port and calls every route the dashboard uses
```

## Python client

```bash
pip install ./clients/python
```
```python
from quantdesk import Client
qd = Client(api_key="qd_...", base_url="http://localhost:8080")
for s in qd.signals(active=True, min_confidence=70):
    print(s.symbol, s.side, s.entry, s.stop, s.target)
```
Create the key on the **Brokers & API** page (Pro plan).

## API

All routes are under `/api/`. Send `Authorization: Bearer <token or API key>`.

`GET health` · `GET plans` · `POST auth/register` · `POST auth/login` · `GET me` · `POST subscribe` ·
`GET snapshot` · `GET asset/:symbol?bars=` · `GET signals` · `GET options/:symbol` · `GET options-unusual` ·
`POST scan` · `POST backtest` · `POST research/optimize|compare|montecarlo` · `GET|POST keys` · `DELETE keys/:id` ·
`GET|POST bots` · `GET bots/:id` · `POST bots/:id/start|stop` · `DELETE bots/:id` · `GET|POST brokers` ·
`POST brokers/:id/test` · `DELETE brokers/:id` · `GET stream` (server-sent events: tick, news, analysis,
opportunities, activity, bot, signal, signalUpdate)

## Current limits

- **Market data is simulated.** The engine generates prices, fundamentals and news until a real data provider is wired in.
- **Bots run in demo mode only.** Broker accounts (Alpaca paper/live, Binance testnet/live) can be connected and
  checked, but the server refuses to run bots on them while prices are simulated, since orders would not match the real market.
- **Plan changes are not billed.** `POST subscribe` switches plan immediately and returns `demo: true`; connect a payment provider before charging customers.
- Tiger Brokers is mentioned on the page but not yet supported by the server.

QuantDesk analyses data for research and education. It is not investment advice; trading carries risk of loss.
