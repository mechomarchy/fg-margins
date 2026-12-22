# FG Margins — Authentic Gourmet BakeShop

Zero-build Omarchy White PWA & Read-Only Companion Chromium Extension for tracking Finished Goods margins, per-customer Wherefour Price Tier margins, multi-level Wherefour BOM cost rollups, and read-only What-If ingredient/labor simulations.

## Features

- **Per-Customer Pricing & Individual Margins (Synced from Wherefour)**:
  - **All Accounts** (default view) organizes active Finished Goods into spaced customer cards in account order, sorted ascending/descending by margin inside each card, while **Multi-Account Prices** groups shared products into per-product comparison cards.
  - Clicking any customer pill shows only the products that customer orders (with their custom Wherefour Price Tier price or US Foods Base Price), sharing the same **Standard Cost** while calculating each customer&rsquo;s individual **Margin %** and **Profit / Unit**.
  - **View Mode** hides technical BOM/WO audit annotations, unpriced/draft items, and Admin-only customer accounts (configurable per customer in **Live Sync & Settings**).
- **Strictly Read-Only Toward Wherefour**:
  - Wherefour remains the single source of truth — this app and its Companion Extension strictly read from Wherefour and never modify ERP data.
- **Interactive Cost Breakdown & Multi-Level BOM Explorer**:
  - Hovering over any **Cost Breakdown** bar pops up a horizontal bar breakdown of **Ingredients**, **Packaging**, **Bakery Labor**, and **Pkg Labor** (exact `$`, `%`, and labor hours).
  - Clicking any product opens the slide-over Inspector Drawer with multi-account margins, `%` cost breakdown cards, Actual WO Avg variance, and an expandable multi-level formula tree (`RM / OH → WIP → WIP → FG`).
- **Profits Tab, Real Blended Margin & High-Impact Levers**:
  - Syncs historical and open Wherefour Sales Orders (read-only, including US Foods quantities and actual billed prices) to compute **Real Blended Margin** (`Total Gross Profit ÷ Total Revenue`) alongside unweighted **Catalog Avg**.
  - Surfaces **Where Your Revenue & Margin Live** (margin-band revenue mix + monthly revenue/profit SVG chart), **Top Money Makers vs. Biggest Drains**, **Margin Impact (`+pt / −pt`)**, **`+$1/cs` pricing leverage**, **Profit / Labor Hour (`$/hr`)**, and **By Customer** profitability drill-down — with Complete-only default, an instant **+ Open/Pending** toggle, `?` hover/tap metric tooltips, and an expandable **`? Guide`** bar.
  - Integrated **High-Impact Levers & Profit Simulator** lets you test 1-click scenarios (`Fix Losers`, `Lift <30% to 30%`, `+$1/cs Top 5 Drags`, `+5% All Prices`, `−5% Top 5 Inputs`), individual SKU price adjustments, and real-spend Labor / Raw Material cost changes live without touching Wherefour.
- **Read-Only What-If Simulator & Where-Used Explorer**:
  - Test hourly labor rate or raw material cost shocks across all active BOMs in real time (with live real-volume period profit impact when Sales Orders are loaded), or trace any raw material, packaging item, labor rate, or WIP across every Finished Good that uses it.
- **Clean View Mode vs. PIN-Gated Admin Tools**:
  - **View Mode** shows **Margins**, **Profits**, **What-If**, and **Where-Used** while strictly excluding hidden Admin-only customer accounts from all margin and profit rollups.
  - Unlocking **Admin Mode** with your private salted SHA-256 PIN reveals **Cost Audit**, **History**, **Quick Sync**, **WF Bridge**, **Live Sync**, **Sync Sales**, audit filters, **CSV / Print**, notes, thresholds, and **Change PIN**.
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
