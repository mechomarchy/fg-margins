/* ==========================================================================
   MV3 BACKGROUND SERVICE WORKER — WHEREFOUR MARGINS BRIDGE (v2.0)
   - Polite bounded concurrency (5 parallel workers + automatic 429/5xx backoff)
     cutting Full Pull from ~2.5 min down to ~22-30s, plus Quick Refresh (~10s)!
   - Dynamically discovers ALL active Price Tiers & Customer tier attachments!
   - Restores Rails session filters cleanly in a finally block.
   ========================================================================== */

const WF_ORIGIN = 'https://authenticgourmet.wherefour.com';
const READ_CONCURRENCY = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runPool(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await workerFn(items[idx], idx);
    }
  }
  const count = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

async function ensureOffscreen() {
  const existing = await chrome.offscreen.hasDocument();
  if (existing) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER'],
    justification: 'Parse Wherefour ERP HTML pages safely (read-only) without opening visible tabs.',
  });
}

async function callOffscreen(op, payload) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', op, ...payload });
  if (!res?.ok) throw new Error(res?.error || `Offscreen ${op} failed`);
  return res.data;
}

async function wfGetHtml(path, retries = 2) {
  const url = path.startsWith('http') ? path : `${WF_ORIGIN}${path}`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, { method: 'GET', credentials: 'include', redirect: 'follow' });
    if (res.url.includes('/users/sign_in')) {
      throw new Error('NOT_LOGGED_IN: Please sign in to authenticgourmet.wherefour.com in Chromium first.');
    }
    if (res.ok) {
      return { status: res.status, url: res.url, html: await res.text() };
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(350 * (attempt + 1));
      continue;
    }
    const err = new Error(`HTTP ${res.status} on GET ${path}`);
    err.httpStatus = res.status;
    throw err;
  }
}

async function checkSession() {
  try {
    const res = await fetch(`${WF_ORIGIN}/inventory?page=1`, { method: 'GET', credentials: 'include', redirect: 'follow' });
    return { loggedIn: res.ok && !res.url.includes('/users/sign_in') };
  } catch {
    return { loggedIn: false };
  }
}

async function pullDynamicPriceTiersAndCustomers(errors, emit) {
  emit(92, 100, 'Discovering all Price Tiers & Customer attachments…');
  const priceTiers = [];
  const customers = [];

  try {
    const list1 = await callOffscreen('parsePriceTiersListPage', { html: (await wfGetHtml('/settings/price_tiers?page=1')).html });
    const tierRefs = [...list1.tiers];
    for (let p = 2; p <= list1.maxPage; p++) {
      const pg = await callOffscreen('parsePriceTiersListPage', { html: (await wfGetHtml(`/settings/price_tiers?page=${p}`)).html });
      for (const t of pg.tiers) if (!tierRefs.some((x) => x.id === t.id)) tierRefs.push(t);
    }

    await runPool(tierRefs, 4, async (tRef) => {
      try {
        const pg1 = await callOffscreen('parsePriceTierPage', {
          html: (await wfGetHtml(`/settings/price_tiers/${tRef.id}/edit?page=1`)).html,
          tierId: tRef.id,
        });
        const allItems = [...pg1.items];
        for (let p = 2; p <= pg1.maxPage; p++) {
          const pgN = await callOffscreen('parsePriceTierPage', {
            html: (await wfGetHtml(`/settings/price_tiers/${tRef.id}/edit?page=${p}`)).html,
            tierId: tRef.id,
          });
          allItems.push(...pgN.items);
        }
        priceTiers.push({ id: tRef.id, name: pg1.name, active: pg1.active, items: allItems });
      } catch (err) {
        errors.push({ url: `/settings/price_tiers/${tRef.id}/edit`, error: err.message });
      }
    });
  } catch (err) {
    errors.push({ url: '/settings/price_tiers', error: err.message });
  }

  try {
    const c1 = await callOffscreen('parseCustomersListPage', { html: (await wfGetHtml('/customers?page=1')).html });
    customers.push(...c1.customers);
    for (let p = 2; p <= c1.maxPage; p++) {
      const cN = await callOffscreen('parseCustomersListPage', { html: (await wfGetHtml(`/customers?page=${p}`)).html });
      customers.push(...cN.customers);
    }
  } catch (err) {
    errors.push({ url: '/customers', error: err.message });
  }

  return { priceTiers, customers };
}

function fmtWherefourDate(d) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${mm}/${dd}/${yy}`;
}

async function pullCustomerSalesOrders(options, errors, emit) {
  const salesSyncedOrderId = options.salesSyncedOrderId ? Number(options.salesSyncedOrderId) : null;
  const openOrderIds = new Set(
    (Array.isArray(options.openOrderIds) ? options.openOrderIds : []).map(Number).filter(Number.isFinite)
  );
  const monthsBack = Number(options.monthsBack) || 12;
  const startPct = options.startPct ?? 94;
  const spanPct = options.spanPct ?? 6;
  const isBackfill = !salesSyncedOrderId;

  emit(
    startPct,
    100,
    isBackfill
      ? `Scanning last ${monthsBack} months of Customer Orders (incl. US Foods)…`
      : 'Checking new & open Customer Orders since last sync…'
  );

  const salesOrders = [];
  const recentOrderItems = [];
  let maxSeenOrderId = salesSyncedOrderId || 0;
  let origFilterParams = null;

  try {
    // Capture current /customers/orders Rails session filter first
    const origPg = await callOffscreen('parseOrdersListPage', { html: (await wfGetHtml('/customers/orders')).html });
    origFilterParams = origPg.filterParams;

    const now = new Date();
    const start = new Date(now);
    start.setMonth(start.getMonth() - monthsBack);
    const qs = new URLSearchParams({
      customer_id: '',
      date_type: 'all',
      delivery_method_id: '',
      end_date: fmtWherefourDate(now),
      filter: '',
      invoiced: '',
      origin: '',
      sales_channel_id: '',
      start_date: fmtWherefourDate(start),
      user_id: '',
    });

    const maxPages = isBackfill ? 60 : 12;
    const toFetchMap = new Map();
    const seenListIds = new Set();

    for (let p = 1; p <= maxPages; p++) {
      const pg = await callOffscreen('parseOrdersListPage', {
        html: (await wfGetHtml(`/customers/orders?${qs.toString()}&page=${p}`)).html,
      });
      if (!pg.orders.length) break;

      let sawNewerOnPage = false;
      for (const ord of pg.orders) {
        seenListIds.add(ord.order_id);
        if (ord.order_id > maxSeenOrderId) maxSeenOrderId = ord.order_id;

        const isNew = !salesSyncedOrderId || ord.order_id > salesSyncedOrderId;
        const wasOpen = openOrderIds.has(ord.order_id);
        if (isNew) sawNewerOnPage = true;
        if (!isNew && !wasOpen) continue;

        if (ord.status === 'canceled') {
          // If a previously tracked open/pending order was canceled, emit status tombstone so it clears cleanly
          if (wasOpen) {
            salesOrders.push({
              id: ord.order_id,
              no: ord.order_number || '',
              dt: ord.order_date || '',
              sd: ord.ship_date || '',
              st: 'canceled',
              cid: null,
              cn: ord.customer_name || '',
              lines: [],
            });
          }
          continue;
        }
        toFetchMap.set(ord.order_id, ord);
      }

      if (isBackfill && p % 4 === 0) {
        emit(
          startPct + Math.round(spanPct * 0.2),
          100,
          `Listing Customer Orders (page ${p}/${pg.maxPage} · ${toFetchMap.size} found)…`
        );
      }

      if (!isBackfill && !sawNewerOnPage) break;
      if (pg.orders.length < 25 || p >= pg.maxPage) break;
    }

    // Any previously open/pending order not seen on scanned list pages still gets refreshed directly
    for (const openId of openOrderIds) {
      if (!seenListIds.has(openId) && !toFetchMap.has(openId)) {
        toFetchMap.set(openId, { order_id: openId });
      }
    }

    const toFetch = [...toFetchMap.values()];
    if (toFetch.length > 0) {
      let done = 0;
      const fetchStart = startPct + Math.round(spanPct * 0.2);
      const fetchSpan = Math.max(1, spanPct - Math.round(spanPct * 0.2));
      await runPool(toFetch, READ_CONCURRENCY, async (ord) => {
        try {
          const parsed = await callOffscreen('parseOrderEditPage', {
            html: (await wfGetHtml(`/customers/orders/${ord.order_id}/edit`, 1)).html,
            orderId: ord.order_id,
            listMeta: ord,
          });
          const status = parsed.status || ord.status || 'unknown';
          const custName = parsed.customer_name || ord.customer_name || '';

          salesOrders.push({
            id: ord.order_id,
            no: parsed.order_number || ord.order_number || '',
            dt: parsed.order_date || ord.order_date || '',
            sd: parsed.ship_date || ord.ship_date || '',
            st: status,
            cid: parsed.customer_id || null,
            cn: custName,
            lines: status === 'canceled' ? [] : (parsed.lines || []),
          });

          if (status !== 'canceled' && parsed.item_ids.length && !/^us\s*foods$/i.test(custName.trim())) {
            recentOrderItems.push({
              order_id: ord.order_id,
              customer_id: parsed.customer_id,
              customer_name: custName,
              item_ids: parsed.item_ids,
            });
          }
        } catch (err) {
          errors.push({ url: `/customers/orders/${ord.order_id}/edit`, error: err.message });
        }
        done++;
        if (done % 10 === 0 || done === toFetch.length) {
          emit(
            Math.min(99, fetchStart + Math.round((done / toFetch.length) * fetchSpan)),
            100,
            `Reading Sales Orders (${done}/${toFetch.length})…`
          );
        }
      });
    }
  } catch (err) {
    errors.push({ url: '/customers/orders', error: err.message });
  } finally {
    if (origFilterParams && origFilterParams.length) {
      try {
        const restoreQs = new URLSearchParams(origFilterParams).toString();
        await wfGetHtml(`/customers/orders?${restoreQs}`, 0);
      } catch {}
    }
  }

  return {
    salesOrders,
    recentOrderItems,
    salesSyncedOrderId: maxSeenOrderId || salesSyncedOrderId || null,
    lastOrderId: maxSeenOrderId || salesSyncedOrderId || null,
  };
}

async function pullSalesOrdersOnly(sendProgress, options = {}) {
  const errors = [];
  const emit = (current, total, message) => sendProgress({ current, total, message });
  const res = await pullCustomerSalesOrders(
    {
      salesSyncedOrderId: options.fullBackfill ? null : (options.salesSyncedOrderId || null),
      openOrderIds: options.openOrderIds || [],
      monthsBack: options.monthsBack || 12,
      startPct: 4,
      spanPct: 95,
    },
    errors,
    emit
  );
  emit(100, 100, `Sales Orders sync complete (${res.salesOrders.length} orders read)!`);
  return {
    generated_at: new Date().toISOString(),
    tenant_url: WF_ORIGIN,
    errors,
    sales_orders: res.salesOrders,
    recent_order_items: res.recentOrderItems,
    sales_synced_order_id: res.salesSyncedOrderId,
    last_order_id: res.lastOrderId,
  };
}

async function pullFullSnapshot(sendProgress, options = {}) {
  const quickOnly = Boolean(options.quick);
  const existingItemIds = Array.isArray(options.existingItemIds) ? options.existingItemIds : [];
  const prevSalesOrderId = options.salesSyncedOrderId ? Number(options.salesSyncedOrderId) : null;
  const openOrderIds = Array.isArray(options.openOrderIds) ? options.openOrderIds : [];
  const errors = [];
  const emit = (current, total, message) => sendProgress({ current, total, message });

  emit(1, 100, quickOnly ? 'Quick Refresh: checking session…' : 'Full Pull: capturing Wherefour session filters…');
  const origInv = await callOffscreen('parseInventoryListPage', { html: (await wfGetHtml('/inventory')).html });
  const origBom = quickOnly ? null : await callOffscreen('parseBomsListPage', { html: (await wfGetHtml('/formulas/boms')).html });

  try {
    let referencedIds = new Set(existingItemIds.map(Number).filter(Number.isFinite));
    let bomsDetail = null;

    if (!quickOnly) {
      // 1. Collect all in-service inventory IDs across all 4 properties
      const props = ['finished_good', 'work_in_progress', 'overhead', 'raw_material'];
      emit(4, 100, 'Listing all Inventory items…');
      for (const prop of props) {
        const first = await callOffscreen('parseInventoryListPage', {
          html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=1`)).html,
        });
        first.ids.forEach((id) => referencedIds.add(id));
        if (first.maxPage > 1) {
          const pages = Array.from({ length: first.maxPage - 1 }, (_, i) => i + 2);
          await runPool(pages, 4, async (p) => {
            const pg = await callOffscreen('parseInventoryListPage', {
              html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=${p}`)).html,
            });
            pg.ids.forEach((id) => referencedIds.add(id));
          });
        }
      }

      // 2. Collect active BOMs list
      emit(12, 100, 'Listing active Formulas / BOMs…');
      const bomRefs = [];
      const firstBomPg = await callOffscreen('parseBomsListPage', {
        html: (await wfGetHtml('/formulas/boms?search=&active=true&inventory_type=&page=1')).html,
      });
      bomRefs.push(...firstBomPg.boms);
      if (firstBomPg.maxPage > 1) {
        const pages = Array.from({ length: firstBomPg.maxPage - 1 }, (_, i) => i + 2);
        await runPool(pages, 4, async (p) => {
          const pg = await callOffscreen('parseBomsListPage', {
            html: (await wfGetHtml(`/formulas/boms?search=&active=true&inventory_type=&page=${p}`)).html,
          });
          bomRefs.push(...pg.boms);
        });
      }

      // 3. Fetch full detail for every active BOM (5 concurrent workers!)
      bomsDetail = [];
      let bomDone = 0;
      await runPool(bomRefs, READ_CONCURRENCY, async (ref) => {
        const qv = ref.bom_version_id ? `?bom_version_id=${ref.bom_version_id}` : '';
        try {
          const { html } = await wfGetHtml(`/formulas/boms/${ref.bom_id}/edit${qv}`);
          const detail = await callOffscreen('parseBomEditPage', { html, bomId: ref.bom_id, bomVersionId: ref.bom_version_id });
          bomsDetail.push(detail);
          if (detail.result_inventory_id) referencedIds.add(detail.result_inventory_id);
          for (const p of detail.pulls) referencedIds.add(p.inventory_id);
        } catch (err) {
          errors.push({ url: `/formulas/boms/${ref.bom_id}/edit`, error: err.message });
        }
        bomDone++;
        if (bomDone % 10 === 0 || bomDone === bomRefs.length) {
          emit(15 + Math.round((bomDone / bomRefs.length) * 28), 100, `Reading BOMs (${bomDone}/${bomRefs.length})…`);
        }
      });
    } else if (referencedIds.size === 0) {
      // Quick Refresh fallback if no existingItemIds passed: list FG + WIP + OH + RM quickly
      const props = ['finished_good', 'work_in_progress', 'overhead', 'raw_material'];
      for (const prop of props) {
        const first = await callOffscreen('parseInventoryListPage', {
          html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=1`)).html,
        });
        first.ids.forEach((id) => referencedIds.add(id));
        const pages = Array.from({ length: Math.max(0, first.maxPage - 1) }, (_, i) => i + 2);
        await runPool(pages, 4, async (p) => {
          const pg = await callOffscreen('parseInventoryListPage', {
            html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=${p}`)).html,
          });
          pg.ids.forEach((id) => referencedIds.add(id));
        });
      }
    }

    // 4. Fetch /inventory/{id}/edit for all items (5 concurrent workers!)
    const allIds = [...referencedIds];
    const inventoryItems = [];
    const fgWipDetails = {};
    let invDone = 0;
    const invStartPct = quickOnly ? 10 : 44;
    const invSpanPct = quickOnly ? 78 : 34;

    await runPool(allIds, READ_CONCURRENCY, async (id) => {
      try {
        const { html } = await wfGetHtml(`/inventory/${id}/edit`, 1);
        const item = await callOffscreen('parseInventoryEditPage', { html, id });
        inventoryItems.push(item);
      } catch (err) {
        errors.push({ url: `/inventory/${id}/edit`, error: err.message });
        try {
          const { html } = await wfGetHtml(`/inventory/${id}`, 1);
          const parsed = await callOffscreen('parseInventoryDetailPage', { html, id });
          inventoryItems.push(parsed.fallbackItem);
          fgWipDetails[id] = parsed.detail;
        } catch (err2) {
          errors.push({ url: `/inventory/${id}`, error: err2.message });
        }
      }
      invDone++;
      if (invDone % 15 === 0 || invDone === allIds.length) {
        emit(invStartPct + Math.round((invDone / allIds.length) * invSpanPct), 100, `Reading Inventory (${invDone}/${allIds.length})…`);
      }
    });

    // 5. Fetch /inventory/{id} detail pages for FGs & WIPs ONLY in Full Pull (5 concurrent workers!)
    if (!quickOnly) {
      const fgWipIds = inventoryItems
        .filter((x) => (x.property === 'finished_good' || x.property === 'work_in_progress') && !fgWipDetails[x.id])
        .map((x) => x.id);
      let detDone = 0;
      await runPool(fgWipIds, READ_CONCURRENCY, async (id) => {
        try {
          const { html } = await wfGetHtml(`/inventory/${id}`, 1);
          const parsed = await callOffscreen('parseInventoryDetailPage', { html, id });
          fgWipDetails[id] = parsed.detail;
        } catch (err) {
          errors.push({ url: `/inventory/${id}`, error: err.message });
        }
        detDone++;
        if (detDone % 15 === 0 || detDone === fgWipIds.length) {
          emit(78 + Math.round((detDone / Math.max(1, fgWipIds.length)) * 14), 100, `Reading On-Hand & WO Avg (${detDone}/${fgWipIds.length})…`);
        }
      });
    }

    // 6. Dynamically pull ALL active Price Tiers & Customer tier attachments
    const { priceTiers, customers } = await pullDynamicPriceTiersAndCustomers(errors, emit);

    // 7. Pull Sales Orders (full 12-month backfill on first sync, incremental + open-order refresh thereafter!)
    const { salesOrders, recentOrderItems, salesSyncedOrderId, lastOrderId } = await pullCustomerSalesOrders(
      {
        salesSyncedOrderId: prevSalesOrderId,
        openOrderIds,
        monthsBack: 12,
        startPct: 94,
        spanPct: 6,
      },
      errors,
      emit
    );

    emit(100, 100, quickOnly ? 'Quick Sync complete!' : 'Full Pull complete!');
    return {
      quick: quickOnly,
      generated_at: new Date().toISOString(),
      tenant_url: WF_ORIGIN,
      errors,
      inventory_items: inventoryItems,
      boms_detail: bomsDetail,
      fg_wip_details: quickOnly ? null : fgWipDetails,
      price_tiers: priceTiers,
      customers,
      sales_orders: salesOrders,
      recent_order_items: recentOrderItems,
      sales_synced_order_id: salesSyncedOrderId,
      last_order_id: lastOrderId,
    };
  } finally {
    try {
      const f1 = origInv.filters;
      await wfGetHtml(`/inventory?search=${encodeURIComponent(f1.search)}&property=${encodeURIComponent(f1.property)}&retired=${encodeURIComponent(f1.retired)}`, 0);
      if (origBom) {
        const f2 = origBom.filters;
        await wfGetHtml(`/formulas/boms?search=${encodeURIComponent(f2.search)}&active=${encodeURIComponent(f2.active)}&inventory_type=${encodeURIComponent(f2.inventory_type)}`, 0);
      }
    } catch {}
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'POPUP_CHECK_SESSION') {
    checkSession().then(sendResponse);
    return true;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'wf-bridge') return;

  port.onMessage.addListener(async (msg) => {
    const { type, requestId, payload } = msg;
    const sendProgress = (p) => {
      try { port.postMessage({ type: 'WF_BRIDGE_PROGRESS', payload: p }); } catch {}
    };

    try {
      if (type === 'WF_CHECK_SESSION') {
        const res = await checkSession();
        port.postMessage({ requestId, payload: res });
      } else if (type === 'WF_PULL_SNAPSHOT') {
        const snap = await pullFullSnapshot(sendProgress, {
          quick: false,
          salesSyncedOrderId: payload?.salesSyncedOrderId || null,
          openOrderIds: payload?.openOrderIds || [],
        });
        port.postMessage({ requestId, payload: snap });
      } else if (type === 'WF_QUICK_REFRESH') {
        const snap = await pullFullSnapshot(sendProgress, {
          quick: true,
          existingItemIds: payload?.existingItemIds || [],
          salesSyncedOrderId: payload?.salesSyncedOrderId || null,
          openOrderIds: payload?.openOrderIds || [],
        });
        port.postMessage({ requestId, payload: snap });
      } else if (type === 'WF_PULL_SALES') {
        const snap = await pullSalesOrdersOnly(sendProgress, {
          salesSyncedOrderId: payload?.salesSyncedOrderId || null,
          openOrderIds: payload?.openOrderIds || [],
          monthsBack: payload?.monthsBack || 12,
          fullBackfill: Boolean(payload?.fullBackfill),
        });
        port.postMessage({ requestId, payload: snap });
      } else if (type === 'WF_PUSH_PLAN') {
        port.postMessage({ requestId, error: 'Read-only mode: writing changes back to Wherefour is disabled.' });
      } else {
        port.postMessage({ requestId, error: 'Unknown bridge request: ' + type });
      }
    } catch (err) {
      port.postMessage({ requestId, error: err?.message || String(err) });
    }
  });
});
