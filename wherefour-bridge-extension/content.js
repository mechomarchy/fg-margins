/* ==========================================================================
   CONTENT SCRIPT RELAY — ONLY RUNS ON FG MARGINS WEB APP ORIGINS
   Bridges window.postMessage <-> chrome.runtime port to background.js
   ========================================================================== */

const SOURCE_APP = 'fg-margins-app';
const SOURCE_EXT = 'wherefour-bridge-ext';
const EXT_VERSION = chrome.runtime.getManifest().version || '1.0.0';

let port = null;

function ensurePort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: 'wf-bridge' });
  port.onMessage.addListener((msg) => {
    window.postMessage({ source: SOURCE_EXT, ...msg }, '*');
  });
  port.onDisconnect.addListener(() => {
    port = null;
  });
  return port;
}

// Announce presence immediately on load
window.postMessage({ source: SOURCE_EXT, type: 'WF_BRIDGE_HELLO', version: EXT_VERSION }, '*');

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== SOURCE_APP) return;

  if (msg.type === 'WF_BRIDGE_PING') {
    window.postMessage({ source: SOURCE_EXT, type: 'WF_BRIDGE_PONG', version: EXT_VERSION }, '*');
    return;
  }

  try {
    const p = ensurePort();
    p.postMessage({
      type: msg.type,
      requestId: msg.requestId,
      payload: msg.payload || {},
    });
  } catch (err) {
    window.postMessage({
      source: SOURCE_EXT,
      requestId: msg.requestId,
      error: err?.message || 'Extension bridge disconnected — reload the page.',
    }, '*');
  }
});
