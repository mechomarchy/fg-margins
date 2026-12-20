/* ==========================================================================
   MV3 BACKGROUND SERVICE WORKER — WHEREFOUR MARGINS BRIDGE
   - Strictly uses your active Chromium Wherefour session cookies.
   - Read-only Pull restores Rails session filters in a finally block.
   - Confirmed Push fetches /inventory/{id}/edit fresh, preserves CSRF + all
     untouched fields, posts PATCH, and readback-verifies every updated item.
   ========================================================================== */

const WF_ORIGIN = 'https://authenticgourmet.wherefour.com';
const PRICE_TIER_IDS = [31680, 31681, 31682];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureOffscreen() {
  const existing = await chrome.offscreen.hasDocument();
  if (existing) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER'],
    justification: 'Parse Wherefour ERP HTML pages and serialize Rails FormData safely without opening visible tabs.',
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
      await sleep(300 * (attempt + 1));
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

async function pullFullSnapshot(sendProgress) {
  const errors = [];
  const emit = (current, total, message) => sendProgress({ current, total, message });

  emit(1, 100, 'Checking Wherefour session & capturing current filters…');
  const origInv = await callOffscreen('parseInventoryListPage', { html: (await wfGetHtml('/inventory')).html });
  const origBom = await callOffscreen('parseBomsListPage', { html: (await wfGetHtml('/formulas/boms')).html });

  try {
    // 1. Collect all in-service inventory IDs across all 4 properties
    const inServiceIds = new Set();
    const props = ['finished_good', 'work_in_progress', 'overhead', 'raw_material'];
    let step = 0;
    for (const prop of props) {
      step++;
      emit(step, 100, `Listing ${prop.replace(/_/g, ' ')} items…`);
      const first = await callOffscreen('parseInventoryListPage', {
        html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=1`)).html,
      });
      first.ids.forEach((id) => inServiceIds.add(id));
      for (let p = 2; p <= first.maxPage; p++) {
        await sleep(100);
        const pg = await callOffscreen('parseInventoryListPage', {
          html: (await wfGetHtml(`/inventory?search=&property=${prop}&retired=false&page=${p}`)).html,
        });
        pg.ids.forEach((id) => inServiceIds.add(id));
      }
    }

    // 2. Collect active BOMs list
    emit(10, 100, 'Listing active Formulas / BOMs…');
    const bomRefs = [];
    const firstBomPg = await callOffscreen('parseBomsListPage', {
      html: (await wfGetHtml('/formulas/boms?search=&active=true&inventory_type=&page=1')).html,
    });
    bomRefs.push(...firstBomPg.boms);
    for (let p = 2; p <= firstBomPg.maxPage; p++) {
      await sleep(100);
      const pg = await callOffscreen('parseBomsListPage', {
        html: (await wfGetHtml(`/formulas/boms?search=&active=true&inventory_type=&page=${p}`)).html,
      });
      bomRefs.push(...pg.boms);
    }

    // 3. Fetch full detail for every active BOM
    const bomsDetail = [];
    const referencedIds = new Set(inServiceIds);
    for (let i = 0; i < bomRefs.length; i++) {
      const ref = bomRefs[i];
      if (i % 8 === 0) emit(15 + Math.round((i / bomRefs.length) * 30), 100, `Reading BOM ${i + 1}/${bomRefs.length}…`);
      await sleep(90);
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
    }

    // 4. Fetch /inventory/{id}/edit for all items (+ detail fallback if HTTP 502)
    const allIds = [...referencedIds];
    const inventoryItems = [];
    const fgWipDetails = {};
    for (let i = 0; i < allIds.length; i++) {
      const id = allIds[i];
      if (i % 15 === 0) emit(45 + Math.round((i / allIds.length) * 35), 100, `Reading Inventory item ${i + 1}/${allIds.length}…`);
      await sleep(80);
      try {
        const { html } = await wfGetHtml(`/inventory/${id}/edit`, 1);
        const item = await callOffscreen('parseInventoryEditPage', { html, id });
        inventoryItems.push(item);
      } catch (err) {
        // Fallback to detail page (e.g. HTTP 502 on item #1238949)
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
    }

    // 5. Fetch /inventory/{id} detail pages for all FGs & WIPs (on-hand + WO stock lot averages)
    const fgWipIds = inventoryItems
      .filter((x) => x.property === 'finished_good' || x.property === 'work_in_progress')
      .map((x) => x.id);
    for (let i = 0; i < fgWipIds.length; i++) {
      const id = fgWipIds[i];
      if (fgWipDetails[id]) continue;
      if (i % 12 === 0) emit(80 + Math.round((i / fgWipIds.length) * 16), 100, `Reading WO stock lots ${i + 1}/${fgWipIds.length}…`);
      await sleep(80);
      try {
        const { html } = await wfGetHtml(`/inventory/${id}`, 1);
        const parsed = await callOffscreen('parseInventoryDetailPage', { html, id });
        fgWipDetails[id] = parsed.detail;
      } catch (err) {
        errors.push({ url: `/inventory/${id}`, error: err.message });
      }
    }

    // 6. Fetch Price Tiers
    emit(97, 100, 'Reading Price Tiers…');
    const priceTiers = [];
    for (const tid of PRICE_TIER_IDS) {
      try {
        const pg1 = await callOffscreen('parsePriceTierPage', { html: (await wfGetHtml(`/settings/price_tiers/${tid}/edit?page=1`)).html, tierId: tid });
        const allItems = [...pg1.items];
        for (let p = 2; p <= pg1.maxPage; p++) {
          await sleep(100);
          const pgN = await callOffscreen('parsePriceTierPage', { html: (await wfGetHtml(`/settings/price_tiers/${tid}/edit?page=${p}`)).html, tierId: tid });
          allItems.push(...pgN.items);
        }
        priceTiers.push({ id: tid, name: pg1.name, active: pg1.active, items: allItems });
      } catch (err) {
        errors.push({ url: `/settings/price_tiers/${tid}/edit`, error: err.message });
      }
    }

    emit(100, 100, 'Snapshot complete!');
    return {
      generated_at: new Date().toISOString(),
      tenant_url: WF_ORIGIN,
      errors,
      inventory_items: inventoryItems,
      boms_detail: bomsDetail,
      fg_wip_details: fgWipDetails,
      price_tiers: priceTiers,
    };
  } finally {
    // Restore original Rails session filters so the user's open Wherefour view is undisturbed
    try {
      const f1 = origInv.filters;
      await wfGetHtml(`/inventory?search=${encodeURIComponent(f1.search)}&property=${encodeURIComponent(f1.property)}&retired=${encodeURIComponent(f1.retired)}`, 0);
      const f2 = origBom.filters;
      await wfGetHtml(`/formulas/boms?search=${encodeURIComponent(f2.search)}&active=${encodeURIComponent(f2.active)}&inventory_type=${encodeURIComponent(f2.inventory_type)}`, 0);
    } catch {}
  }
}

async function executePushPlan(plan, sendProgress) {
  const steps = plan?.allSteps || [];
  const results = [];
  let updatedCount = 0;
  let verifiedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    sendProgress({
      current: i + 1,
      total: steps.length,
      message: `Updating (${i + 1}/${steps.length}) Phase ${s.phase}: ${s.name}…`,
    });
    await sleep(140);

    try {
      // 1. Fresh GET /inventory/{id}/edit
      const editPage = await wfGetHtml(`/inventory/${s.id}/edit`, 1);
      const { action, before, entries } = await callOffscreen('buildPatchFormEntries', {
        html: editPage.html,
        updates: {
          newStdCostStr: s.newStdCostStr,
          newBasePriceStr: s.newBasePriceStr,
        },
      });

      // 2. Build FormData & submit PATCH
      const fd = new FormData();
      for (const [k, v] of entries) fd.append(k, v);
      const postUrl = action.startsWith('http') ? action : `${WF_ORIGIN}${action || `/inventory/${s.id}`}`;
      const postRes = await fetch(postUrl, {
        method: 'POST',
        body: fd,
        credentials: 'include',
        redirect: 'follow',
      });
      if (!postRes.ok || postRes.url.endsWith('/edit')) {
        throw new Error(`Wherefour rejected update (HTTP ${postRes.status}, url=${postRes.url})`);
      }
      updatedCount++;

      // 3. Readback verify
      await sleep(100);
      const verifyPage = await wfGetHtml(`/inventory/${s.id}/edit`, 1);
      const after = await callOffscreen('parseInventoryEditPage', { html: verifyPage.html, id: s.id });

      const stdOk = s.newStdCost == null
        ? Math.abs(after.standard_cost - Number(before.standard_cost_raw || 0)) < 1e-6
        : Math.abs(after.standard_cost - Number(s.newStdCost)) < 1e-5;
      const bpOk = s.newBasePrice == null
        ? String(after.base_price_raw) === String(before.base_price_raw)
        : Math.abs(after.base_price - Number(s.newBasePrice)) < 1e-4;
      const safeOk = after.sku === before.sku && after.retired === before.retired;
      const verified = stdOk && bpOk && safeOk;

      if (verified) verifiedCount++;
      else failedCount++;

      results.push({
        id: s.id,
        name: s.name,
        phase: s.phase,
        newStdCost: s.newStdCost,
        newStdCostStr: s.newStdCostStr,
        newBasePrice: s.newBasePrice,
        newBasePriceStr: s.newBasePriceStr,
        verified,
        error: verified ? null : 'Readback mismatch',
      });
    } catch (err) {
      failedCount++;
      results.push({ id: s.id, name: s.name, phase: s.phase, verified: false, error: err?.message || String(err) });
    }
  }

  return { updatedCount, verifiedCount, failedCount, results };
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
        const snap = await pullFullSnapshot(sendProgress);
        port.postMessage({ requestId, payload: snap });
      } else if (type === 'WF_PUSH_PLAN') {
        const res = await executePushPlan(payload?.plan, sendProgress);
        port.postMessage({ requestId, payload: res });
      } else {
        port.postMessage({ requestId, error: 'Unknown bridge request: ' + type });
      }
    } catch (err) {
      port.postMessage({ requestId, error: err?.message || String(err) });
    }
  });
});
