# The Calculator — Authentic Gourmet BakeShop

Zero-build Omarchy White PWA & Read-Only Companion Chromium Extension for tracking Finished Goods margins, per-customer Wherefour Price Tier margins, real volume-weighted profitability, multi-level Wherefour BOM cost rollups, and interactive read-only What-If simulations.

## Features

- **Per-Customer Pricing, Curated Catalogs & Individual Margins (Synced from Wherefour)**:
  - **All Accounts** organizes active Finished Goods into spaced customer cards in account order, sorted ascending/descending by margin inside each card, while **Multi-Account Prices** groups shared products into per-product comparison cards.
  - Clicking any customer pill filters to the products that customer buys (sharing the same **Standard Cost** while calculating each customer&rsquo;s individual **Margin %** and **Profit / Unit**).
  - Admin Mode includes **Edit Catalog** (with checklist, SKU paste matcher, sync from orders, and a **Lock this list** toggle) so curated customer Order Guides stay exact across future Wherefour syncs.
  - **View Mode** hides technical BOM/WO audit annotations, unpriced/draft items, and Admin-only customer accounts (configurable per customer in **Live Sync & Settings**).
- **Strictly Read-Only Toward Wherefour**:
  - Wherefour remains the single source of truth — this app and its Companion Extension strictly read from Wherefour and never modify ERP data.
- **Interactive Product What-If Workspace (Slide-Over Drawer)**:
  - Clicking any product opens a zero-jump slide-over workspace with a **pinned top Sandbox Dock** showing live before/after **Unit Cost**, **Price / Case**, **Margin**, and **Period Profit** (with one-click **Copy Plan**, **→ Profits Sim**, and **Reset**).
  - Symmetrical **Test Price** and **Margin** steppers & inputs paired with an integrated slider, quick target margin chips (`30%–50%`), and a live hover/tap **`?` Volume Cushion** break-even tooltip right beside `Margin`.
  - **Production & Forecast Levers**: test **Batch Yield** (spreading ingredients & labor while keeping per-case packaging constant), **Bakery / Packaging batch labor hours**, and **Forecast case volume**.
  - **Interactive Multi-Level Formula Tree**: click any BOM line (including nested sub-WIP ingredients) to simulate unit cost or qty per case, and optionally promote any simulated ingredient/packaging cost globally across all recipes.
- **Profits Tab, Real Blended Margin & Live Levers**:
  - Syncs historical and open Wherefour Sales Orders (read-only, including US Foods quantities and actual billed prices) to compute **Real Blended Margin** (`Total Gross Profit ÷ Total Revenue`) alongside unweighted **Catalog Avg**.
  - Pop-up insight modals for **Where Your Revenue & Margin Live** (margin-band revenue mix + monthly revenue/profit SVG chart) and **Top 15 Money Makers & Biggest Drains** (ranked by true percentage-point margin drag so small one-off orders never crowd out real volume drags).
  - Always-visible side-by-side scrollable **Pricing Levers** (all active FGs) and **Cost & Labor Levers** (all active BOM inputs ranked by real spend) with per-pane live search and reset, plus **By Product**, **By Customer**, and **Money Losers & Drags** drill-downs, `?` tooltips, and an expandable **`? Guide`** bar.
- **Read-Only What-If Simulator & Where-Used Explorer**:
  - Test hourly labor rate or raw material cost shocks across all active BOMs in real time (with live real-volume period profit impact when Sales Orders are loaded), or trace any raw material, packaging item, labor rate, or WIP across every Finished Good that uses it.
- **Clean View Mode vs. PIN-Gated Admin Tools**:
  - **View Mode** shows **Margins**, **Profits**, **What-If**, and **Where-Used** while strictly excluding hidden Admin-only customer accounts from all margin and profit rollups.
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
