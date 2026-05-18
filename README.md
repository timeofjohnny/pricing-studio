# Pricing Studio

Local web UI for managing iOS in-app-purchase / subscription pricing across all
175 App Store territories. No CLI, no jq, no npm — just Node.js (v20+) talking
directly to the App Store Connect REST API.

![screenshot placeholder](.github/screenshot.png)

## What it does

- **Pull** existing IAPs, subscriptions, localizations, prices and privacy URL
  from App Store Connect into a local `apps/<bundle>/pricing.json`.
- **Edit** per-country pricing through a 175-row table — change the coefficient
  for a country, or override a single cell with an exact Apple price tier.
- **Apply presets** built from public datasets:
  - **World Bank PPP** (raw `PA.NUS.PPP / PA.NUS.FCRF`, 175-country coverage
    via iosdevmax fallback)
  - **Big Mac Index** (54 countries) + PPP fallback for the rest
- **Push** the result back to App Store Connect. Diff-first: only what actually
  changed gets POSTed. Idempotent re-runs do near-zero writes.

## Quick start

```bash
git clone <your-fork> && cd pricing-studio
cp .env.example .env
# Fill ASC_KEY_ID / ASC_ISSUER_ID / ASC_PRIVATE_KEY_PEM in .env
node scripts/pricing_ui.mjs
# → opens http://127.0.0.1:8765
```

### Getting an App Store Connect API key

1. https://appstoreconnect.apple.com → Users and Access → Integrations
2. Click "+" → role **App Manager** (needed for write/push)
3. Download the `.p8` file (you can only download once — keep it safe)
4. Note the **Key ID** (10 chars) and **Issuer ID** (UUID)
5. Paste contents into `.env`

## Workflow

1. Open http://127.0.0.1:8765
2. Click **Pull from ASC** → select your app → Apply
3. Edit coefficients in the table (cells under each product column show local
   prices snapped to real Apple price tiers)
4. **Save** (writes `apps/<bundle>/pricing.json` and regenerates pricing rows)
5. **Push to ASC** when ready

## Pricing model

Each country sits in exactly one tier bucket. Tier = pricing class coefficient
applied to `base_price_usd`:

```json
"tiers": {
  "1.00": ["USA"],
  "0.80": ["DEU", "FRA", "GBR", ...],
  "0.30": ["RUS", "UKR", "BLR", ...],
  ...
}
```

The local price for a country = `base_price_usd × coef × fx_to_local → snap to
nearest Apple tier (with .99 / .95 / .49 charm preference)`.

Per-product, per-country overrides live in `products[].local_prices` and take
precedence over the coefficient formula. Set them via the dropdown that opens
when you click on a price cell.

## Data sources

- **Apple price-tier catalog** — `scripts/fetch_apple_tiers.mjs`, refreshed
  every 30 days.
- **FX rates** — [fawazahmed0/exchange-api](https://github.com/fawazahmed0/exchange-api)
  via CDN, refreshed every 24h.
- **PPP** — [World Bank Open Data](https://data.worldbank.org/)
  (`PA.NUS.PPP / PA.NUS.FCRF`).
- **Big Mac** — [The Economist big-mac-data](https://github.com/TheEconomist/big-mac-data).
- **iosdevmax fallback** — [iosdevmax/ppp-pricing](https://github.com/iosdevmax/ppp-pricing)
  for territories World Bank doesn't cover (microstates, sanctioned regions,
  Taiwan).

## Architecture

```
scripts/
  asc_api.mjs              JWT auth + REST helpers (GET / POST / PATCH / DELETE)
  pull_asc.mjs             read products + prices + localizations from ASC
  push_asc.mjs             write back to ASC (diff-first, parallel POSTs)
  fetch_apple_tiers.mjs    sync Apple's price-tier catalog
  fetch_ppp.mjs            sync World Bank PPP table
  fetch_bigmac.mjs         sync Big Mac Index
  fetch_iosdevmax.mjs      sync iosdevmax fallback table
  regen_pricing.mjs        recompute per-country pricing rows (FX × coef → tier snap)
  regen_presets.mjs        rebuild data-driven presets from their caches
  pricing_ui.mjs           HTTP server (~25 endpoints) — single file
  pricing_ui.html          Single-page UI (~2500 lines vanilla JS)

presets/
  world-bank-ppp.json      seed preset, full 175-country coverage
  big-mac-hybrid.json      seed preset, Big Mac + PPP fallback

apps/<bundle_id>/
  pricing.json             one file per app — products, groups, tiers, pricing rows
```

All state lives in plain JSON files. No database. No build step.

## Rate limits

Apple ASC API allows ~3500 requests per hour per JWT token. A typical push
makes 30–600 requests depending on how much actually changed. If you hit a 429
the client backs off automatically (1s → 2s → 4s → 8s).

## Caveats

- **JSON:API atomic operations** for IAP price schedules use a non-standard
  `${manualPriceN}` template-ID syntax — verified to work against Apple's API
  but undocumented.
- **Subscription pricing** can't be set in bulk — Apple requires one
  `POST /v1/subscriptionPrices` per (subscription, territory).
- Apple Auto-Equalize adds country-specific VAT to the prices you push, so a
  re-pull may show slightly different ratios from what you set. Set
  `products[].local_prices[iso3]` to override exactly.

## License

MIT. See LICENSE.
