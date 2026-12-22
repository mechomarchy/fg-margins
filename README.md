# The Calculator — Authentic Gourmet BakeShop

Zero-build Omarchy White PWA & Read-Only Companion Chromium Extension for tracking Finished Goods margins, per-customer Wherefour Price Tier margins, real volume-weighted profitability, multi-level Wherefour BOM cost rollups, and interactive read-only cost & profit simulations.

## Features

- **Per-Customer Pricing, Curated Catalogs & Individual Margins (Synced from Wherefour)**:
  - **All Accounts** organizes active Finished Goods into spaced customer cards in account order, sorted ascending/descending by margin inside each card, while **Multi-Account Prices** groups shared products into per-product comparison cards.
  - Clicking any customer pill filters to the products that customer buys (sharing the same **Standard Cost** while calculating each customer&rsquo;s individual **Margin %** and **Profit / Unit**).
  - Admin Mode includes **Edit Catalog** (with checklist, SKU paste matcher, sync from orders, and a **Lock this list** toggle) so curated customer Order Guides stay exact across future Wherefour syncs.
  - **View Mode** hides technical BOM/WO audit annotations, unpriced/draft items, and Admin-only customer accounts (configurable per customer in **Live Sync & Settings**).
- **Strictly Read-Only Toward Wherefour**:
  - Wherefour remains the single source of truth — this app and its Companion Extension strictly read from Wherefour and never modify ERP data.
- **Interactive Product Simulation Workspace (Slide-Over Drawer)**:
  - Clicking any product opens a zero-jump slide-over workspace with a **pinned top Sandbox Dock** showing live before/after **Unit Cost**, **Price / Case**, **Margin**, and **Period Profit** (with global **`Sim: ON / OFF`**, **Copy Plan**, and universal **Reset**).
  - Symmetrical **Test Price** (`±$1`) and **Margin** (`±1%`) steppers & inputs paired with an integrated slider, quick target margin chips (`30%–50%`), and a live hover/tap **`?` Volume Cushion** break-even tooltip right beside `Margin`.
  - **Production & Forecast Levers**: test **Batch Yield** (spreading ingredients & labor while keeping per-case packaging constant), **Bakery / Packaging batch labor hours**, and **Forecast case volume** — all propagating automatically across Margins and Profits.
  - **Interactive Multi-Level Formula Tree**: edit any pull's cost directly on the right (Enter or click outside to apply globally across all recipes) and expand sub-WIP recipes inline.
- **Profits Tab, Real Blended Margin & Live Levers**:
  - Syncs historical and open Wherefour Sales Orders (read-only, including US Foods quantities and actual billed prices) to compute **Real Blended Margin** (`Total Gross Profit ÷ Total Revenue`) alongside unweighted **Catalog Avg**.
  - Clicking the **Real Blended Margin** KPI card opens the **Where Your Revenue & Margin Live** modal (4-band revenue mix + monthly revenue/profit SVG chart) with zero extra toolbar clutter.
  - **By Product**, **By Customer**, and **Money Losers & Drags** drill-downs (with affected simulated products automatically consolidated to the top), `?` tooltips, and an expandable **`? Guide`** bar.
- **Inventory Use & Cost Levers**:
  - Unified input command center for every **Labor** rate, **Raw Material**, **Packaging** item, and **WIP**: shows real period spend & usage, live inline cost simulation (`±$1/hr` for labor, `±10%` or direct cost entry for ingredients/packaging) with auto-consolidation of simulated inputs to the top, global **`Sim: ON / OFF`** A/B toggle, sortable columns, and inline Where-Used BOM drill-downs with live simulated cost deltas.
- **Clean View Mode vs. PIN-Gated Admin Tools**:
  - **View Mode** shows **Margins**, **Profits**, and **Inventory Use** while strictly excluding hidden Admin-only customer accounts from all margin and profit rollups.
  - Unlocking **Admin Mode** with your private salted SHA-256 PIN reveals **Cost Audit**, **History**, **Quick Sync**, **WF Bridge**, **Live Sync**, **Sync Sales**, **Edit Catalog**, audit filters, **CSV / Print**, notes, thresholds, and **Change PIN**.
- **Privacy-First Hosting & Multi-Device Live Sync**:
  - Zero recipes, standard costs, or customer prices are committed to GitHub Pages source code. Live catalog data syncs privately across desktop & phone via Firebase Realtime Database (`/fg_margins/MAIN.json`).

## Companion Chromium Extension (`wherefour-bridge-extension/` — v2.2.0)

Load the included unpacked MV3 extension once in Chromium to enable fast **read-only** live syncs using your active Wherefour browser session:

1. Open `chrome://extensions` in Chromium and enable **Developer mode**.
2. Click **Load unpacked** and select `fg-margins/wherefour-bridge-extension` (click **Reload `↻`** after updates).
3. Stay signed in to `https://authenticgourmet.wherefour.com/` and unlock **Admin Mode** in the app:
   - **`⚡ Quick Sync` (~10s)**: refreshes selling prices, standard costs, all active Price Tiers, and new/open Sales Orders since your last sync.
   - **`↻ Sync Sales` (~15s first backfill, ~2s incremental)**: pulls Wherefour Sales Orders (all customers including US Foods, line quantities, actual billed prices, dates, and statuses) to power the **Profits** tab and **Real Blended Margin**.
   - **`Full Pull` (~25s)**: 5× parallel pull including all active formulas/BOMs, weighted-average WO costs, Price Tiers, and Sales Orders.

## One-Time Firebase Rule Setup

Add `fg_margins` to your Firebase Realtime Database Rules:

```json
{
  "rules": {
    "fg_margins": {
      ".read": true,
      ".write": true
    }
  }
}
```

## Local Development & Verification

```bash
# Run engine unit tests
node tests/engine.test.mjs

# Start a local dev server
python3 -m http.server 8780
```
