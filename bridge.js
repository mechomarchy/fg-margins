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

  async pullSnapshot() {
    return this._request('WF_PULL_SNAPSHOT', {}, 600000);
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
    'On Hand',
    'BOM Status / Flags',
  ];

  const rows = [];
  if (accountMode === 'all') {
    for (const r of model.accountMarginRows) {
      const f = r.fg;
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
        f.onHand,
        f.flags.join('; '),
      ]);
    }
  } else {
    for (const f of model.fgRows) {
      const accEntry = accountMode === 'usf'
        ? f.accountEntries[0]
        : (f.customAccounts.find((a) => a.accountId === accountMode) || f.accountEntries[0]);
      rows.push([
        f.name,
        f.sku,
        accEntry.accountName,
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
        f.onHand,
        f.flags.join('; '),
      ]);
    }
  }

  const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\r\n');
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`authentic-gourmet-fg-margins-${accountMode}-${stamp}.csv`, csv, 'text/csv;charset=utf-8');
}

export function exportPushPlanJson(plan) {
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(
    `wherefour-update-plan-${stamp}.json`,
    JSON.stringify(plan, null, 2),
    'application/json;charset=utf-8'
  );
}
