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
- **Read-Only What-If Simulator & Where-Used Explorer**:
  - Test hourly labor rate or raw material cost shocks across all active BOMs in real time (ephemeral preview only), or trace any raw material, packaging item, labor rate, or WIP across every Finished Good that uses it.
- **Clean View Mode vs. PIN-Gated Admin Tools**:
  - **View Mode** shows only **Margins**, **What-If**, and **Where-Used** with clean margin filters.
  - Unlocking **Admin Mode** with your private salted SHA-256 PIN reveals **Cost Audit**, **History**, **Quick Sync**, **WF Bridge**, **Live Sync**, audit filters, **CSV / Print**, notes, thresholds, and **Change PIN**.
- **Privacy-First Hosting & Multi-Device Live Sync**:
  - Zero recipes, standard costs, or customer prices are committed to GitHub Pages source code. Live catalog data syncs privately across desktop & phone via Firebase Realtime Database (`/fg_margins/MAIN.json`).

## Companion Chromium Extension (`wherefour-bridge-extension/` — v2.1.1)

Load the included unpacked MV3 extension once in Chromium to enable fast **read-only** live syncs using your active Wherefour browser session:

1. Open `chrome://extensions` in Chromium and enable **Developer mode**.
2. Click **Load unpacked** and select `fg-margins/wherefour-bridge-extension` (click **Reload `↻`** after updates).
3. Stay signed in to `https://authenticgourmet.wherefour.com/` and unlock **Admin Mode** in the app:
   - **`⚡ Quick Sync` (~10s)**: refreshes selling prices, standard costs, all active Price Tiers, and brand-new Customer Orders since your last sync.
   - **`Full Pull` (~25s)**: 5× parallel pull including all active formulas/BOMs, weighted-average WO costs, Price Tiers, and Customer Orders.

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
