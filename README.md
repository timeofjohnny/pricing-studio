# Pricing Studio

A local studio for managing App Store in-app purchase pricing across all 175
territories. It reads and writes App Store Connect directly, keeps your catalog
in plain JSON files on your own machine, and never sends anything anywhere until
you press push.

```bash
cp .env.example .env.local   # add your App Store Connect API key
npm install
npm run dev                  # http://localhost:3000
```

## What it does

**Prices every territory from one number.** You set a base price in USD and a
coefficient per territory; the studio converts at live exchange rates and snaps
the result onto the exact price points Apple sells. Charming prices are
preferred, so a computed 5.12 € becomes 4.99 €, and a computed ¥1187 becomes
¥1200.

**Keeps intent, not output.** The document stores the base price, the
coefficients and whatever prices you pinned by hand — nothing else. Change one
coefficient and every affected territory follows. A pinned price stays pinned
until you release it.

**Previews before it writes.** Pull shows a diff before touching your files.
Push shows a plan, grouped into categories you can switch off individually;
anything that would delete something upstream starts switched off. Both
directions are idempotent: running them twice does close to nothing the second
time.

**Nothing reaches disk until you save.** Applying a preset, applying a template,
pulling from Apple and opening an old snapshot all land in the editor as unsaved
changes — you see the effect across all 175 rows first, then save or discard. The
save itself is preceded by an automatic snapshot, so even a committed mistake is
one click from being undone.

## Setting up API access

1. In App Store Connect, go to **Users and Access → Integrations → App Store
   Connect API** and create a key with the **App Manager** role. Lower roles can
   read but not write, so pushes will fail.
2. Download the `.p8` file — Apple allows this once.
3. Put the key id, issuer id and the file's contents into `.env.local`, or store
   them in the macOS Keychain under the service `pricing-studio` (see
   `.env.example` for the exact commands).

The first time you price anything, sync Apple's price-point ladder from
**Settings → Reference data**. It takes about a minute and is cached for a
month; without it, prices are rounded rather than snapped to real tiers.

## The layout

Three screens, because almost everything belongs next to the prices it changes.

**Pricing** is the workspace. The header carries the controls that rewrite what
is below it — a template for the catalog, a preset for the coefficients, and
pull/push against Apple. Under it sits the product strip, where each card is a
column in the table and its base price is editable in place. Then the table
itself: 175 territories, sortable and filterable, with inline coefficients,
per-cell pinned prices and introductory offers.

**History** lists the snapshots taken before each save. Opening one loads it
back into the editor for review rather than overwriting anything.

**Settings** holds what is genuinely configuration: the app's identity, the
status of your API credentials, and the reference data every price depends on.

## How a price is computed

```
base price (USD) × territory coefficient × exchange rate
  → nearest Apple price point, preferring charming values within 8%
```

A pinned price skips the formula entirely. Presets are just coefficient sets:
the built-in ones derive from World Bank purchasing-power parity and The
Economist's Big Mac index, with a curated fallback for territories those omit —
so every territory always has a value and none get silently dropped on push.

## Working from the command line

```bash
npm run list                 # apps, presets and templates in this workspace
npm run pull                 # list apps visible to your API key
npm run pull -- 1234567890   # pull one app (add --dry-run to preview only)
npm run push                 # print the plan for the active app
npm run push -- --apply      # actually write to App Store Connect
npm run push -- --apply --skip pricing,screenshots

npm run sync:fx              # refresh exchange rates
npm run sync:price-points    # refresh Apple's price-point ladder
npm run preset:ppp           # rebuild the World Bank PPP preset
npm run preset:bigmac        # rebuild the Big Mac preset
```

## Tests

```bash
npm test                     # everything, about a second
npm run test:watch           # re-run on change
npm run test:ui              # browser reporter
```

Tests run against a throwaway workspace: the setup points `PRICING_STUDIO_ROOT`
at a fresh temporary directory and supplies a generated signing key, so nothing
under `apps/` is ever read or written and no request could be accepted by Apple.
App Store Connect itself is stubbed at the `fetch` boundary, which keeps the real
request building, paging, retries and error mapping under test.

## Where things live

```
apps/<bundle id>/app.json    one document per app: catalog, coefficients, pinned prices
presets/<slug>.json          coefficient sets
templates/<slug>.json        catalog blueprints, with {bundle} placeholders
assets/                      review screenshots
data/territories.json        Apple's territory catalog
.studio/                     active app, caches, snapshots — all regenerable
```

```
src/core/domain/             schema, Apple's vocabulary, the territory catalog
src/core/pricing/            the engine: FX, price points, resolution
src/core/asc/                App Store Connect: client, pull, merge, push, plan
src/core/migration/          reading the 1.x format
src/server/                  storage, services and server actions
src/features/                one folder per area of the UI
src/components/ui/           shadcn/ui primitives
cli/                         the same operations, without a browser
```

`src/core` knows nothing about React or Next.js, and the pricing engine runs
unchanged in the browser and on the server — which is why the price previewed in
the table is byte-for-byte the price that gets pushed.

## Upgrading from 1.x

```bash
npm run migrate
```

This reads the old `apps/*/pricing.json`, presets, templates, caches and
snapshots, and writes them in the current format. Nothing is deleted.

The one substantive change is pricing. Version 1 wrote every computed
per-territory price back into the document, which made a stored price
indistinguishable from a derived one — and meant changing a coefficient had no
visible effect. The migration recomputes each stored price and keeps an override
only where it genuinely differs. On a real catalog that turned 700 stored prices
into 7 real overrides, and shrank the document from 184 KB to 24 KB.

## Notes on Apple's API

- **Promotional offer codes are permanent.** Apple reserves the code and name
  after deletion, so an offer's identity can never be edited. The studio locks
  those fields once an offer exists upstream and tells you to use a new code.
- **Subscription prices are one POST per territory.** There is no bulk endpoint,
  so a full re-price is a few hundred requests. The client runs six at a time and
  retries anything that stalls, one at a time, reporting whatever still fails.
- **Auto-equalization adds local tax.** Apple may adjust what you push. Pull
  afterwards to see exactly what it settled on; anything that no longer matches
  the coefficient comes back as a pinned price.
- **Rate limits** are roughly 3500 requests per hour per key. The client backs
  off on 429 and 5xx: 1s, 2s, 4s, 8s.

## License

MIT. See [LICENSE](LICENSE).
