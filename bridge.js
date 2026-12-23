/* ==========================================================================
   WHEREFOUR BRIDGE CLIENT & IMPORT/EXPORT HELPERS
   - Detects the Companion Chromium Extension (`wherefour-bridge-extension`)
     via window.postMessage handshake.
   - Streams live progress events for 1-click Read-Only Pull and Explicitly
     Confirmed Push (Phase 1 WIPs -> Phase 2 FGs -> Phase 3 Base Prices).
   - Provides zero-extension fallbacks: Snapshot JSON import/export,
     Antigravity Update Plan JSON export, and Excel-ready Margins CSV export.
   ========================================================================== */

const BRIDGE_SOURCE_APP = 'fg-margins-app';
const BRIDGE_SOURCE_EXT = 'wherefour-bridge-ext';

let reqCounter = 0;

export class WherefourBridgeClient {
  constructor(callbacks = {}) {
    this.onConnectionChange = callbacks.onConnectionChange || (() => {});
    this.onProgress = callbacks.onProgress || (() => {});
    this.connected = false;
    this.extensionVersion = null;
    this.loggedIn = null;
    this._pending = new Map();

    this._onMessage = this._onMessage.bind(this);
    window.addEventListener('message', this._onMessage);
  }

  _onMessage(event) {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== BRIDGE_SOURCE_EXT) return;

    if (msg.type === 'WF_BRIDGE_HELLO' || msg.type === 'WF_BRIDGE_PONG') {
      this.connected = true;
      this.extensionVersion = msg.version || '1.0.0';
      if (typeof msg.loggedIn === 'boolean') this.loggedIn = msg.loggedIn;
      this.onConnectionChange({
        connected: true,
        version: this.extensionVersion,
        loggedIn: this.loggedIn,
      });
    }

    if (msg.type === 'WF_BRIDGE_PROGRESS') {
      this.onProgress(msg.payload || {});
      return;
    }

    if (msg.requestId && this._pending.has(msg.requestId)) {
      const { resolve, reject, timer } = this._pending.get(msg.requestId);
      clearTimeout(timer);
      this._pending.delete(msg.requestId);
      if (msg.error) {
        reject(new Error(msg.error));
      } else {
        resolve(msg.payload);
      }
    }
  }

  ping() {
    window.postMessage({ source: BRIDGE_SOURCE_APP, type: 'WF_BRIDGE_PING' }, '*');
  }

  _request(type, payload = {}, timeoutMs = 300000) {
    return new Promise((resolve, reject) => {
      if (!this.connected) {
        reject(new Error('Wherefour Companion Extension is not installed or active on this tab.'));
        return;
      }
      const requestId = `req_${++reqCounter}_${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        if (this._pending.has(requestId)) {
          this._pending.delete(requestId);
          reject(new Error('Wherefour bridge request timed out.'));
        }
      }, timeoutMs);
      this._pending.set(requestId, { resolve, reject, timer });
      window.postMessage({ source: BRIDGE_SOURCE_APP, type, requestId, payload }, '*');
    });
  }

  async checkSession() {
    const res = await this._request('WF_CHECK_SESSION', {}, 15000);
    this.loggedIn = Boolean(res?.loggedIn);
    this.onConnectionChange({
      connected: true,
      version: this.extensionVersion,
      loggedIn: this.loggedIn,
    });
    return res;
  }

  async pullSnapshot(options = {}) {
    const opts = typeof options === 'object' && options !== null ? options : { salesSyncedOrderId: options };
    return this._request(
      'WF_PULL_SNAPSHOT',
      {
        salesSyncedOrderId: opts.salesSyncedOrderId || null,
        openOrderIds: opts.openOrderIds || [],
      },
      600000
    );
  }

  async quickRefresh(existingItemIds = [], options = {}) {
    const opts = typeof options === 'object' && options !== null ? options : { salesSyncedOrderId: options };
    return this._request(
      'WF_QUICK_REFRESH',
      {
        existingItemIds,
        salesSyncedOrderId: opts.salesSyncedOrderId || null,
        openOrderIds: opts.openOrderIds || [],
      },
      300000
    );
  }

  async pullSalesOrders(options = {}) {
    return this._request(
      'WF_PULL_SALES',
      {
        salesSyncedOrderId: options.salesSyncedOrderId || null,
        openOrderIds: options.openOrderIds || [],
        monthsBack: options.monthsBack || 12,
        fullBackfill: Boolean(options.fullBackfill),
      },
      600000
    );
  }

  async pushConfirmedPlan(plan) {
    return this._request('WF_PUSH_PLAN', { plan }, 600000);
  }
}

/* ---------- Download & CSV Export Helpers ---------- */

export function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/**
 * Export Finished Goods Margins CSV (supports US Foods default view OR all-accounts expanded view).
 */
export function exportMarginsCsv(model, accountMode = 'all') {
  const headers = [
    'Inventory Item',
    'SKU',
    'Account',
    'Selling Price',
    'True Cascaded Cost',
    'Stored Wherefour Cost',
    'Cost Drift ($)',
    'Margin (%)',
    'Profit / Case ($)',
    'Percent Labor (%)',
    'Ingredients ($)',
    'Packaging ($)',
    'Labor Bakery ($)',
    'Labor Packaging ($)',
    'Labor Hours / Case',
    'Actual WO Avg Cost',
    'BOM Status / Flags',
  ];

  const rows = [];
  if (accountMode === 'all') {
    for (const r of model.accountMarginRows) {
      const f = r.fg;
      if (f.isIgnored) continue;
      rows.push([
        f.name,
        f.sku,
        r.accountName + (r.isDefaultAccount ? ' (Default)' : ''),
        r.price > 0 ? r.price.toFixed(2) : '',
        f.cascadedUnit.toFixed(2),
        f.storedStd.toFixed(2),
        f.deltaVsStored.toFixed(2),
        r.margin != null ? r.margin.toFixed(1) + '%' : '',
        r.profit != null ? r.profit.toFixed(2) : '',
        f.laborPctCost != null ? Math.round(f.laborPctCost) + '%' : '',
        f.components.ingredients.toFixed(2),
        f.components.packaging.toFixed(2),
        f.components.laborBakery.toFixed(2),
        f.components.laborPackaging.toFixed(2),
        f.totalLaborHrs.toFixed(3),
        f.wavgCost != null ? f.wavgCost.toFixed(2) : '',
        f.flags.join('; '),
      ]);
    }
  } else {
    const activeAcc = (model.accounts || []).find((a) => a.id === accountMode) || model.defaultAccount;
    const isDef = !activeAcc || activeAcc.isDefault;
    const boughtSet = isDef
      ? null
      : new Set([
          ...((model.accountCatalogs?.[activeAcc.id] || []).map(Number)),
          ...model.fgRows.filter((f) => f.customAccounts.some((ca) => ca.accountId === activeAcc.id)).map((f) => f.id),
        ]);
    for (const f of model.fgRows) {
      if (f.isIgnored) continue;
      if (boughtSet && !boughtSet.has(f.id)) continue;
      const custom = isDef ? null : f.customAccounts.find((a) => a.accountId === activeAcc.id);
      const accEntry = custom || f.accountEntries[0];
      const acctLabel = isDef ? accEntry.accountName : (custom ? activeAcc.name : `${activeAcc.name} (Base Price)`);
      rows.push([
        f.name,
        f.sku,
        acctLabel,
        accEntry.price > 0 ? accEntry.price.toFixed(2) : '',
        f.cascadedUnit.toFixed(2),
        f.storedStd.toFixed(2),
        f.deltaVsStored.toFixed(2),
        accEntry.margin != null ? accEntry.margin.toFixed(1) + '%' : '',
        accEntry.profit != null ? accEntry.profit.toFixed(2) : '',
        f.laborPctCost != null ? Math.round(f.laborPctCost) + '%' : '',
        f.components.ingredients.toFixed(2),
        f.components.packaging.toFixed(2),
        f.components.laborBakery.toFixed(2),
        f.components.laborPackaging.toFixed(2),
        f.totalLaborHrs.toFixed(3),
        f.wavgCost != null ? f.wavgCost.toFixed(2) : '',
        f.flags.join('; '),
      ]);
    }
  }

  const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`authentic-gourmet-fg-margins-${accountMode}-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportProfitsCsv(profitsModel, subView = 'products') {
  const stamp = new Date().toISOString().slice(0, 10);
  const period = profitsModel?.period || '12m';
  if (subView === 'customers') {
    const headers = [
      'Customer',
      'Orders',
      'SKUs Bought',
      'Cases Sold',
      'Revenue ($)',
      'COGS ($)',
      'Gross Profit ($)',
      'Blended Margin (%)',
      'Share of Revenue (%)',
      'Share of Profit (%)',
      'Top Profit Item',
    ];
    const rows = (profitsModel?.customerRows || []).map((c) => [
      c.accountName,
      c.orderCount,
      c.skuCount,
      c.casesSold.toFixed(2),
      c.revenue.toFixed(2),
      c.cogs.toFixed(2),
      c.profit.toFixed(2),
      c.blendedMargin != null ? c.blendedMargin.toFixed(1) + '%' : '',
      c.revSharePct != null ? c.revSharePct.toFixed(1) + '%' : '',
      c.profitSharePct != null ? c.profitSharePct.toFixed(1) + '%' : '',
      c.topProduct?.name || '',
    ]);
    const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
    downloadTextFile(`authentic-gourmet-customer-profits-${period}-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
    return;
  }

  const headers = [
    'Finished Good',
    'SKU',
    'Cases Sold',
    'Orders',
    'Avg Billed Price ($)',
    'Current BOM Cost ($)',
    'Revenue ($)',
    'COGS ($)',
    'Gross Profit ($)',
    'Blended Margin (%)',
    'Margin Drag / Lift (pts)',
    'Share of Profit (%)',
    'Share of Revenue (%)',
    'Total Labor Hours',
    'Profit / Labor Hour ($)',
    '+$1/Case Impact ($)',
  ];
  const rows = (profitsModel?.productRows || []).map((r) => [
    r.name,
    r.sku,
    r.casesSold.toFixed(2),
    r.orderCount,
    r.avgBilledPrice.toFixed(2),
    r.unitCost.toFixed(2),
    r.revenue.toFixed(2),
    r.cogs.toFixed(2),
    r.profit.toFixed(2),
    r.margin != null ? r.margin.toFixed(1) + '%' : '',
    r.marginDragPts != null ? r.marginDragPts.toFixed(2) : '',
    r.profitSharePct != null ? r.profitSharePct.toFixed(1) + '%' : '',
    r.revSharePct != null ? r.revSharePct.toFixed(1) + '%' : '',
    r.laborHours.toFixed(2),
    r.profitPerLaborHr != null ? r.profitPerLaborHr.toFixed(2) : '',
    r.plusOneDollarImpact.toFixed(2),
  ]);
  const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
  downloadTextFile(`authentic-gourmet-product-profits-${period}-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportPlanningCsv(planModel, onlyChanged = false) {
  const stamp = new Date().toISOString().slice(0, 10);
  const rowsSrc = (planModel?.rows || []).filter((r) => !onlyChanged || r.isChanged);
  const headers = [
    'Finished Good',
    'SKU',
    'Status / Action',
    'Current Price ($)',
    'Planned Price ($)',
    'Price Change ($)',
    'Price Change (%)',
    'BOM Cost ($)',
    'Current Margin (%)',
    'Planned Margin (%)',
    'Margin Shift (pts)',
    'Base Cases',
    'Projected Cases',
    'Volume Change (%)',
    'Base Profit ($)',
    'Projected Profit ($)',
    'Profit Delta ($)',
    'Labor Hours Delta',
    'Base Profit / Labor Hr ($)',
    'Break-Even Vol Drop Cushion (%)',
  ];
  const rows = rowsSrc.map((r) => [
    r.name,
    r.sku,
    r.volumeSource === 'drop'
      ? 'STOP MAKING'
      : r.priceDelta > 0.004
        ? 'RAISE PRICE'
        : r.priceDelta < -0.004
          ? 'LOWER PRICE'
          : 'UNCHANGED',
    r.basePrice.toFixed(2),
    r.simPrice.toFixed(2),
    r.priceDelta.toFixed(2),
    r.priceChangePct.toFixed(1) + '%',
    r.simCost.toFixed(2),
    r.baseMargin != null ? r.baseMargin.toFixed(1) + '%' : '',
    r.simMargin != null ? r.simMargin.toFixed(1) + '%' : '',
    r.marginDeltaPts.toFixed(1),
    r.baseCases.toFixed(1),
    r.simCases.toFixed(1),
    r.volumeChangePct.toFixed(1) + '%',
    r.baseProfit.toFixed(2),
    r.simProfit.toFixed(2),
    r.profitDelta.toFixed(2),
    r.laborHoursDelta.toFixed(1),
    r.baseProfitPerLaborHr != null ? r.baseProfitPerLaborHr.toFixed(2) : '',
    r.breakevenVolDropPct != null ? r.breakevenVolDropPct.toFixed(1) + '%' : '',
  ]);
  const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
  const suffix = onlyChanged ? 'changed-plan' : 'full-plan';
  downloadTextFile(`the-calculator-forecast-${suffix}-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportPushPlanJson(plan) {
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(
    `wherefour-update-plan-${stamp}.json`,
    JSON.stringify(plan, null, 2),
    'application/json;charset=utf-8'
  );
}
