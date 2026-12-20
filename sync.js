/* ==========================================================================
   LIVE MULTI-DEVICE SYNC ENGINE (FIREBASE REALTIME DATABASE REST + SSE)
   - Zero external SDK / zero build step: pure fetch() + native EventSource.
   - Syncs under `/fg_margins/{BOARD_ID}.json` on Carl's Firebase RTDB project.
   - Read-only devices listen live via SSE without pushing writes.
   - Gracefully handles Firebase permission rules (shows copyable rule snippet
     while staying 100% functional locally via localStorage).
   ========================================================================== */

const SYNC_CONFIG_KEY = 'fg-margins:sync:v1';

export const DEFAULT_FIREBASE_URL = 'https://scrabble-scorekeeper-9949c-default-rtdb.firebaseio.com';
export const DEFAULT_BOARD_ID = 'MAIN';

function generateDeviceId() {
  return 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function normalizeDbUrl(raw) {
  let s = (raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/\/+$/, '');
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
      return '';
    }
    return u.origin;
  } catch {
    return '';
  }
}

export function normalizeBoardId(raw) {
  return (raw || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
}

function isValidRemotePayload(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.catalog && typeof data.catalog === 'object' && data.catalog.items) return true;
  if (typeof data.version === 'number' && data.accounts) return true;
  return false;
}

export class MarginsSyncManager {
  constructor(callbacks = {}) {
    this.onRemoteState = callbacks.onRemoteState || (() => {});
    this.onStatusChange = callbacks.onStatusChange || (() => {});
    this.getLocalSharedState = callbacks.getLocalSharedState || (() => null);

    this.config = this._loadConfig();
    this.status = 'local'; // 'local' | 'connecting' | 'live' | 'offline' | 'permission' | 'error'
    this.statusMessage = 'Local only';
    this.lastSyncAt = null;
    this.localRevision = 0;

    this._eventSource = null;
    this._pushTimer = null;
    this._reconnectTimer = null;
    this._pollTimer = null;
    this._reconnectDelay = 1500;
    this._pendingPush = false;

    this._bindLifecycleEvents();
  }

  _loadConfig() {
    const defaults = {
      dbUrl: normalizeDbUrl(DEFAULT_FIREBASE_URL),
      boardId: DEFAULT_BOARD_ID,
      enabled: true,
      deviceId: generateDeviceId(),
    };
    try {
      const raw = localStorage.getItem(SYNC_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          ...defaults,
          dbUrl: normalizeDbUrl(parsed.dbUrl || DEFAULT_FIREBASE_URL),
          boardId: normalizeBoardId(parsed.boardId || DEFAULT_BOARD_ID) || DEFAULT_BOARD_ID,
          enabled: parsed.enabled !== false,
          deviceId: parsed.deviceId || defaults.deviceId,
        };
      }
    } catch {}
    return defaults;
  }

  _saveConfig() {
    try {
      localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(this.config));
    } catch {}
  }

  applyParamsFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const boardParam = normalizeBoardId(params.get('board') || '');
      const dbParam = normalizeDbUrl(params.get('db') || '');
      if (!boardParam && !dbParam) return false;
      if (dbParam) this.config.dbUrl = dbParam;
      if (boardParam) this.config.boardId = boardParam;
      this.config.enabled = true;
      this._saveConfig();
      if (window.history?.replaceState) {
        window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
      }
      return true;
    } catch {
      return false;
    }
  }

  isConfigured() {
    return Boolean(this.config.enabled && this.config.dbUrl && this.config.boardId);
  }

  getEndpointUrl() {
    if (!this.config.dbUrl || !this.config.boardId) return '';
    return `${this.config.dbUrl}/fg_margins/${encodeURIComponent(this.config.boardId)}.json`;
  }

  getShareUrl() {
    const base = window.location.origin + window.location.pathname;
    if (!this.isConfigured()) return base;
    const params = new URLSearchParams();
    params.set('board', this.config.boardId);
    if (this.config.dbUrl !== DEFAULT_FIREBASE_URL) {
      params.set('db', this.config.dbUrl);
    }
    return `${base}?${params.toString()}`;
  }

  configure({ dbUrl, boardId, enabled = true }) {
    const cleanDb = normalizeDbUrl(dbUrl || DEFAULT_FIREBASE_URL);
    const cleanBoard = normalizeBoardId(boardId || DEFAULT_BOARD_ID) || DEFAULT_BOARD_ID;
    this.config.dbUrl = cleanDb;
    this.config.boardId = cleanBoard;
    this.config.enabled = Boolean(enabled && cleanDb);
    this._saveConfig();
    this.disconnect(false);
    if (this.config.enabled) {
      return this.connect();
    }
    this._setStatus('local', 'Local only');
    return Promise.resolve({ ok: true, mode: 'local' });
  }

  _setStatus(status, message) {
    this.status = status;
    this.statusMessage = message;
    this.onStatusChange({ status, message, lastSyncAt: this.lastSyncAt });
  }

  _bindLifecycleEvents() {
    window.addEventListener('online', () => {
      if (this.isConfigured()) this.connect();
    });
    window.addEventListener('offline', () => {
      if (this.isConfigured()) this._setStatus('offline', 'Offline — saved locally');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.isConfigured() && navigator.onLine) {
        if (this.status === 'offline' || this.status === 'error' || !this._eventSource) {
          this.connect();
        } else {
          this.pullNow(true);
        }
      }
    });
  }

  disconnect(disable = false) {
    if (this._eventSource) {
      try { this._eventSource.close(); } catch {}
      this._eventSource = null;
    }
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    if (this._pushTimer) { clearTimeout(this._pushTimer); this._pushTimer = null; }
    if (disable) {
      this.config.enabled = false;
      this._saveConfig();
      this._setStatus('local', 'Local only');
    }
  }

  async connect() {
    if (!this.isConfigured()) {
      this._setStatus('local', 'Local only');
      return { ok: true, mode: 'local' };
    }

    this._setStatus('connecting', 'Connecting…');

    const pullResult = await this.pullNow();
    if (!pullResult.ok) {
      if (!navigator.onLine) {
        this._setStatus('offline', 'Offline — saved locally');
        this._scheduleReconnect();
      } else if (pullResult.permissionDenied) {
        this._setStatus('permission', 'Add fg_margins rule in Firebase');
      } else {
        this._setStatus('error', pullResult.error || 'Could not reach Firebase');
        this._scheduleReconnect();
      }
      return pullResult;
    }

    if (!pullResult.hasData && this.getLocalSharedState()) {
      const seeded = await this.pushNow();
      if (!seeded.ok) return seeded;
    }

    this._openStream();

    if (this._pollTimer) clearInterval(this._pollTimer);
    this._pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine && this.isConfigured()) {
        this.pullNow(true);
      }
    }, 30000);

    return { ok: true, hasData: pullResult.hasData };
  }

  async pullNow(silent = false) {
    const url = this.getEndpointUrl();
    if (!url) return { ok: false, error: 'Missing database URL or board ID' };

    try {
      const res = await fetch(url, { method: 'GET', cache: 'no-store' });
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            permissionDenied: true,
            error: 'Permission denied — enable "fg_margins" in Firebase RTDB rules',
          };
        }
        return { ok: false, error: `Database returned HTTP ${res.status}` };
      }
      const data = await res.json();
      this.lastSyncAt = Date.now();
      if (!silent) this._setStatus('live', 'Live');
      if (isValidRemotePayload(data)) {
        this._handleIncomingData(data);
        return { ok: true, hasData: true };
      }
      return { ok: true, hasData: false };
    } catch {
      return { ok: false, error: navigator.onLine ? 'Network error reaching Firebase' : 'Offline' };
    }
  }

  _openStream() {
    const url = this.getEndpointUrl();
    if (!url || typeof EventSource === 'undefined') return;
    if (this._eventSource) {
      try { this._eventSource.close(); } catch {}
    }

    try {
      const es = new EventSource(url);
      this._eventSource = es;

      es.addEventListener('open', () => {
        this._reconnectDelay = 1500;
        this._setStatus('live', 'Live');
      });

      es.addEventListener('put', (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          this.lastSyncAt = Date.now();
          if (payload?.path === '/' && isValidRemotePayload(payload.data)) {
            this._handleIncomingData(payload.data);
          } else if (payload?.path && payload.path !== '/') {
            this.pullNow(true);
          }
        } catch {}
      });

      es.addEventListener('patch', () => {
        this.pullNow(true);
      });

      es.addEventListener('cancel', () => {
        this._setStatus('permission', 'Add fg_margins rule in Firebase');
      });

      es.onerror = () => {
        if (!this.isConfigured()) return;
        if (!navigator.onLine) {
          this._setStatus('offline', 'Offline — saved locally');
        } else {
          this._setStatus('connecting', 'Reconnecting…');
        }
        try { es.close(); } catch {}
        this._eventSource = null;
        this._scheduleReconnect();
      };
    } catch {
      this._scheduleReconnect();
    }
  }

  _scheduleReconnect() {
    if (!this.isConfigured()) return;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(20000, Math.round(this._reconnectDelay * 1.6));
    this._reconnectTimer = setTimeout(() => {
      if (this.isConfigured() && navigator.onLine) this.connect();
    }, delay);
  }

  _handleIncomingData(data) {
    if (!isValidRemotePayload(data)) return;
    if (this._pendingPush) return;
    const rev = Number(data.revision) || 0;
    if (rev > 0 && rev <= this.localRevision) return;
    if (rev > this.localRevision) this.localRevision = rev;
    this.onRemoteState(data);
  }

  schedulePush() {
    if (!this.isConfigured()) return;
    if (!this.getLocalSharedState()) return;
    this._pendingPush = true;
    if (this._pushTimer) clearTimeout(this._pushTimer);
    this._pushTimer = setTimeout(() => {
      this._pushTimer = null;
      this.pushNow();
    }, 350);
  }

  async pushNow() {
    const url = this.getEndpointUrl();
    const state = this.getLocalSharedState();
    if (!url || !state) {
      this._pendingPush = false;
      return { ok: false, error: 'Sync disabled or view-only mode' };
    }
    const nextRev = Math.max(Date.now(), this.localRevision + 1);
    this.localRevision = nextRev;
    const payload = {
      ...state,
      revision: nextRev,
      updatedBy: this.config.deviceId,
      updatedAt: new Date().toISOString(),
    };

    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      this._pendingPush = false;
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          this._setStatus('permission', 'Add fg_margins rule in Firebase');
          return { ok: false, permissionDenied: true, error: 'Permission denied' };
        }
        return { ok: false, error: `HTTP ${res.status}` };
      }
      this.lastSyncAt = Date.now();
      this._setStatus('live', 'Live');
      return { ok: true };
    } catch {
      this._pendingPush = false;
      if (!navigator.onLine) {
        this._setStatus('offline', 'Offline — queued locally');
      }
      return { ok: false, error: 'Network error' };
    }
  }
}
