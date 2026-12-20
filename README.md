# FG Margins — Authentic Gourmet BakeShop

Zero-build Omarchy White PWA & Companion Chromium Extension for tracking Finished Goods margins, multi-account customer pricing, multi-level Wherefour BOM cost rollups, and live What-If ingredient/labor simulations.

## Features

- **Multi-Account Pricing & Individual Margins**:
  - **US Foods (Default)** links directly to Wherefour&rsquo;s Inventory `base_price` (`inventory[base_prices_attributes][][price]`).
  - Add custom selling prices for any other customer/distributor (**Sysco**, **PFG**, or any custom account via **+ Account**).
  - Every customer price shares the exact same **Standard Cost** while calculating its own **individual Margin %** and **Profit / Case** — viewable per account or expanded across **All Accounts**.
- **Privacy-First Hosting**:
  - Zero recipes, standard costs, or customer prices are committed to GitHub Pages source code. Live catalog data lives strictly in your browser, your private Firebase RTDB node, and your local Wherefour Companion Extension.
- **Multi-Level BOM Cost Rollup (Depth 1 &rarr; 3)**:
  - Solves `RM / Overhead → WIP → WIP → FG` bottom-up via topological sort, catching stale WIPs that Wherefour&rsquo;s 1-level formula view misses.
  - Breaks down every product&rsquo;s unit cost into **Ingredients**, **Packaging**, **Bakery Labor**, **Packaging Labor**, and **Overhead**, matching your `% Labor` (`Total Labor ÷ Total Cost`) worksheet.
- **Standard Cost Audit & Red Flag Detection**:
  - Separates clean Phase 1 WIP updates (4 decimals) and Phase 2 FG updates (2 decimals) from BOM anomalies (manual overrides, incomplete BOMs, missing labor/packaging, label-vs-yield mismatches, and HTTP-502 items).
- **Interactive Pricing & What-If Simulator**:
  - Edit any price inline, type a target Margin %, run the **Bulk Margin Floor** calculator, or simulate Labor rate / Raw Material shocks across all 189 active BOMs in real time.
- **Actual Work Order Cost Comparison & History**:
  - Displays actual recent WO lot unit costs and weighted-average on-hand costs alongside BOM Standard Cost, plus snapshot history comparison and printable sheets.
- **Multi-Device Live Sync (Firebase RTDB)**:
  - Real-time REST + SSE sync across desktop & phone under `/fg_margins/MAIN.json`, starting in **View-only** mode on new devices until unlocked with PIN (`5313` default).

## Companion Chromium Extension (`wherefour-bridge-extension/`)

Authentic Gourmet&rsquo;s Wherefour subscription uses browser session access rather than REST API keys. Load the included unpacked MV3 extension once in Chromium to enable **1-click Live Pull** and **explicitly confirmed Push** right from the web app:

1. Open `chrome://extensions` in Chromium.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `fg-margins/wherefour-bridge-extension`.
4. Stay signed in to `https://authenticgourmet.wherefour.com/` — the **WF Bridge** pill in the top bar turns green automatically.
5. Every Push requires reviewing the **Dry-Run Queue Modal**, checking the live-write confirmation box, and automatically verifies every updated item via readback.

*(Without the extension — e.g. on mobile — you can still view live data, stage edits, import snapshot JSONs, export Excel CSVs, or export `wherefour-update-plan.json` for Antigravity `/browser`.)*

## One-Time Firebase Rule Setup

To enable multi-device live sync alongside `order-board` and `mixed-pallets`, add `fg_margins` to your Firebase Realtime Database Rules:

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
# Run engine verification unit tests
node tests/engine.test.mjs

# Start a local dev server
python3 -m http.server 8765
```
