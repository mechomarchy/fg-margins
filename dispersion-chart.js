/* ==========================================================================
   INTERACTIVE MULTI-ACCOUNT PRICE DISPERSION CHART & TOOLTIP MODULE
   - Connected dumbbell SVG chart (Margin % Spread & Price $/cs Spread)
     adapted and enhanced from the Data Playground Lens 7 for direct use
     on Margins, Profits, and the Product Inspector Drawer.
   - Pure HTML/SVG generator (zero DOM mutations; Node-testable).
   ========================================================================== */

function escSvg(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function truncLabel(str, maxLen = 28) {
  const s = String(str || '');
  return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + '…' : s;
}

function fmtCompactUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 10_000) return `${sign}$${(a / 1_000).toFixed(1)}k`;
  return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
}

function niceLinearScale(minVal, maxVal, pixelStart, pixelEnd, tickCount = 7) {
  let lo = Number.isFinite(minVal) ? minVal : 0;
  let hi = Number.isFinite(maxVal) ? maxVal : 100;
  if (lo === hi) {
    lo -= Math.abs(lo) * 0.1 || 2;
    hi += Math.abs(hi) * 0.1 || 2;
  }
  if (lo > hi) [lo, hi] = [hi, lo];
  const span = hi - lo;
  const rawStep = span / Math.max(2, tickCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const mult = norm <= 1.2 ? 1 : norm <= 2.4 ? 2 : norm <= 3 ? 2.5 : norm <= 6 ? 5 : 10;
  const step = mult * mag;
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let t = niceMin; t <= niceMax + step * 0.001; t += step) {
    ticks.push(Math.abs(t) < 1e-10 ? 0 : Number(t.toPrecision(10)));
  }
  const denom = niceMax - niceMin || 1;
  const map = (v) => pixelStart + ((v - niceMin) / denom) * (pixelEnd - pixelStart);
  return { min: niceMin, max: niceMax, ticks, step, map };
}

export function priceSourceLabel(src) {
  if (src === 'billed') return 'Billed Avg';
  if (src === 'billed_hist') return 'Prior Billed';
  if (src === 'tier') return 'Price Tier';
  if (src === 'list') return 'List Ref';
  return 'Catalog';
}

/**
 * Full-width Interactive Connected Dumbbell Chart showing multi-account
 * price & margin discrepancies across Finished Goods.
 */
export function buildMultiAccountDispersionSvg(rows, options = {}) {
  const width = Math.max(520, Number(options.width) || 920);
  const metric = options.metric === 'price' ? 'price' : 'margin';
  const redThreshold = Number(options.redThreshold) || 40;
  const yellowThreshold = Number(options.yellowThreshold) || 45;
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 24;
  const selectedFgId = options.selectedFgId != null ? Number(options.selectedFgId) : null;
  const showLiftCol = Boolean(options.showLiftCol) && (rows || []).some((r) => (r.alignToHighestProfitLift || 0) >= 1);

  const shown = (rows || []).slice(0, limit);
  if (!shown.length) {
    return `<div class="disp-empty-canvas">No multi-account items match this filter. Try switching to <strong>All Multi-Account</strong> or clearing search.</div>`;
  }

  const rowH = 30;
  const padL = width < 680 ? 156 : 210;
  const padR = showLiftCol ? 152 : 96;
  const padT = 32;
  const padB = 34;
  const chartBodyH = shown.length * rowH;
  const height = Math.max(150, padT + padB + chartBodyH);
  const plotW = Math.max(180, width - padL - padR);
  const x0 = padL;
  const x1 = padL + plotW;

  const vals = [];
  for (const r of shown) {
    if (metric === 'price') {
      vals.push(r.simCost, r.minPrice, r.maxPrice, r.baseMinPrice, r.baseMaxPrice);
      for (const t of r.tiers || []) vals.push(t.simPrice, t.basePrice);
    } else {
      vals.push(r.minMargin, r.maxMargin, r.baseMinMargin, r.baseMaxMargin, redThreshold, yellowThreshold);
      for (const t of r.tiers || []) vals.push(t.simMargin, t.baseMargin);
    }
  }
  const finiteVals = vals.filter((v) => v != null && Number.isFinite(v));
  const minVal = finiteVals.length ? Math.min(...finiteVals) : 0;
  const maxVal = finiteVals.length ? Math.max(...finiteVals) : 60;
  const xScale = niceLinearScale(
    minVal - (metric === 'price' ? 2 : 3),
    maxVal + (metric === 'price' ? 3 : 4),
    x0,
    x1,
    7
  );

  let zonesSvg = '';
  if (metric === 'margin') {
    const xRed = Math.max(x0, Math.min(x1, xScale.map(redThreshold)));
    const xYel = Math.max(x0, Math.min(x1, xScale.map(yellowThreshold)));
    zonesSvg = `
      <rect x="${x0}" y="${padT}" width="${Math.max(0, xRed - x0).toFixed(1)}" height="${chartBodyH}" fill="rgba(200,30,30,0.052)" />
      <rect x="${xRed.toFixed(1)}" y="${padT}" width="${Math.max(0, xYel - xRed).toFixed(1)}" height="${chartBodyH}" fill="rgba(180,83,9,0.045)" />
      <line x1="${xRed.toFixed(1)}" y1="${padT}" x2="${xRed.toFixed(1)}" y2="${padT + chartBodyH}" stroke="#c81e1e" stroke-width="1.35" stroke-dasharray="4 3" />
      <text x="${xRed.toFixed(1)}" y="${padT - 9}" text-anchor="middle" font-size="10" font-weight="800" fill="#c81e1e">${redThreshold}% Floor</text>
    `;
  } else {
    zonesSvg = `
      <text x="${x0}" y="${padT - 9}" text-anchor="start" font-size="10" font-weight="700" fill="#64748b">Red tick = Shared BOM Cost · Dots = Account Selling Prices ($/cs)</text>
    `;
  }

  const xGrid = xScale.ticks
    .map((t) => {
      const px = xScale.map(t);
      const lbl = metric === 'price' ? `$${t.toFixed(t % 1 === 0 ? 0 : 2)}` : `${t}%`;
      return `
        <line x1="${px.toFixed(1)}" y1="${padT}" x2="${px.toFixed(1)}" y2="${padT + chartBodyH}" stroke="rgba(15,23,42,0.06)" />
        <text x="${px.toFixed(1)}" y="${padT + chartBodyH + 18}" text-anchor="middle" class="disp-axis-tick">${escSvg(lbl)}</text>
      `;
    })
    .join('');

  const labelChars = width < 680 ? 20 : 28;
  const rowEls = shown
    .map((r, i) => {
      const y = padT + i * rowH;
      const cy = y + rowH / 2;
      const isSelected = selectedFgId != null && r.fgId === selectedFgId;

      const lo = xScale.map(metric === 'price' ? r.minPrice : r.minMargin);
      const hi = xScale.map(metric === 'price' ? r.maxPrice : r.maxMargin);
      const baseLo = xScale.map(metric === 'price' ? r.baseMinPrice : r.baseMinMargin);
      const baseHi = xScale.map(metric === 'price' ? r.baseMaxPrice : r.baseMaxMargin);

      const simChangedSpread =
        Math.abs(r.spreadPts - r.baseSpreadPts) >= 0.1 || Math.abs(r.spreadUsd - r.baseSpreadUsd) >= 0.05;

      const spreadLbl =
        metric === 'price'
          ? r.spreadUsd >= 0.05
            ? `Δ $${r.spreadUsd.toFixed(2)}`
            : 'Even'
          : r.spreadPts >= 0.15
            ? `Δ ${r.spreadPts.toFixed(1)} pt`
            : 'Even';

      const spreadColor = r.hasBelowFloor
        ? '#c81e1e'
        : r.hasPriceGap
          ? '#b45309'
          : '#157a3c';

      // Baseline ghost connector when simulation tightened or moved the spread
      const ghostLine = simChangedSpread
        ? `<line x1="${baseLo.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${baseHi.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="3 2.5" stroke-opacity="0.65" />`
        : '';

      const costTick =
        metric === 'price'
          ? `<line x1="${xScale.map(r.simCost).toFixed(1)}" y1="${(cy - 7).toFixed(1)}" x2="${xScale.map(r.simCost).toFixed(1)}" y2="${(cy + 7).toFixed(1)}" stroke="#c81e1e" stroke-width="2.2" stroke-linecap="round" />`
          : '';

      const placedDotX = [];
      const jitterOffsets = [0, -4.2, 4.2, -7.0, 7.0];
      const dots = r.tiers
        .map((t) => {
          const v = metric === 'price' ? t.simPrice : t.simMargin;
          if (v == null || !Number.isFinite(v)) return '';
          const px = xScale.map(v);
          const overlapCount = placedDotX.filter((prevX) => Math.abs(prevX - px) < 6.2).length;
          placedDotX.push(px);
          const dy = jitterOffsets[overlapCount % jitterOffsets.length] || 0;

          let ghostDot = '';
          const bv = metric === 'price' ? t.basePrice : t.baseMargin;
          if (bv != null && Math.abs(v - bv) >= (metric === 'price' ? 0.05 : 0.15)) {
            const bpx = xScale.map(bv);
            ghostDot = `<circle cx="${bpx.toFixed(1)}" cy="${(cy + dy).toFixed(1)}" r="4" fill="#ffffff" stroke="${escSvg(t.accountColor || '#2744b8')}" stroke-width="1.4" stroke-dasharray="2 1.5" opacity="0.7" />`;
          }

          return `
            ${ghostDot}
            <circle class="disp-tier-dot" data-disp-fg="${r.fgId}" data-disp-acct="${escSvg(t.accountId)}" cx="${px.toFixed(1)}" cy="${(cy + dy).toFixed(1)}" r="6" fill="${escSvg(t.accountColor || '#2744b8')}" stroke="#ffffff" stroke-width="1.6" />
          `;
        })
        .join('');

      const liftHtml =
        showLiftCol && r.alignToHighestProfitLift >= 1
          ? `<text x="${width - 8}" y="${(cy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" font-weight="800" fill="#157a3c">+${escSvg(fmtCompactUsd(r.alignToHighestProfitLift))}</text>`
          : '';

      const rowBg = isSelected
        ? `<rect x="2" y="${y}" width="${width - 4}" height="${rowH}" rx="4" fill="rgba(39,68,184,0.09)" />`
        : i % 2 === 1
          ? `<rect x="2" y="${y}" width="${width - 4}" height="${rowH}" fill="rgba(15,23,42,0.022)" />`
          : '';

      return `
        <g class="disp-tier-row ${isSelected ? 'selected' : ''}" data-disp-fg="${r.fgId}">
          ${rowBg}
          <text x="${padL - 10}" y="${(cy + 3.5).toFixed(1)}" text-anchor="end" font-size="11" font-weight="700" fill="#0f172a" class="disp-row-lbl">${escSvg(truncLabel(r.name, labelChars))}</text>
          ${ghostLine}
          <line x1="${lo.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${hi.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${r.hasBelowFloor ? '#c81e1e' : r.hasPriceGap ? '#d97706' : '#64748b'}" stroke-width="2.8" stroke-opacity="${r.hasPriceGap ? '0.68' : '0.4'}" stroke-linecap="round" />
          ${costTick}
          ${dots}
          <text x="${x1 + 9}" y="${(cy + 3.5).toFixed(1)}" font-size="10.5" font-weight="800" fill="${spreadColor}">${escSvg(spreadLbl)}</text>
          ${liftHtml}
        </g>
      `;
    })
    .join('');

  return `
    <svg class="disp-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Multi-Account Price Dispersion Chart">
      <rect x="${x0}" y="${padT}" width="${plotW}" height="${chartBodyH}" fill="#ffffff" stroke="#cbd5e1" stroke-width="1" rx="5" />
      ${zonesSvg}
      ${xGrid}
      ${rowEls}
    </svg>
  `;
}

/**
 * Compact inline horizontal dumbbell bar for the Product Inspector Drawer.
 * Visually shows where every account sits relative to the red margin floor.
 */
export function buildMiniDispersionBarSvg(dispItem, options = {}) {
  if (!dispItem || !dispItem.tiers || dispItem.tiers.length < 2) return '';
  const width = 440;
  const height = 56;
  const padL = 16;
  const padR = 16;
  const x0 = padL;
  const x1 = width - padR;
  const cy = 26;
  const redThreshold = Number(options.redThreshold) || 40;
  const yellowThreshold = Number(options.yellowThreshold) || 45;

  const margins = dispItem.tiers.map((t) => t.simMargin).filter((v) => v != null && Number.isFinite(v));
  const minM = Math.min(...margins, redThreshold - 6);
  const maxM = Math.max(...margins, yellowThreshold + 6);
  const xScale = niceLinearScale(minM - 2, maxM + 2, x0, x1, 5);

  const xRed = Math.max(x0, Math.min(x1, xScale.map(redThreshold)));
  const lo = xScale.map(dispItem.minMargin);
  const hi = xScale.map(dispItem.maxMargin);

  const placedX = [];
  const jitters = [0, -6, 6, -10, 10];
  const dots = dispItem.tiers
    .map((t) => {
      if (t.simMargin == null) return '';
      const px = xScale.map(t.simMargin);
      const overlaps = placedX.filter((p) => Math.abs(p - px) < 9).length;
      placedX.push(px);
      const dy = jitters[overlaps % jitters.length] || 0;
      const tip = `${t.accountName}: $${t.simPrice.toFixed(2)} (${t.simMargin.toFixed(1)}%)`;
      return `
        <circle cx="${px.toFixed(1)}" cy="${(cy + dy).toFixed(1)}" r="6" fill="${escSvg(t.accountColor || '#2744b8')}" stroke="#ffffff" stroke-width="1.6">
          <title>${escSvg(tip)}</title>
        </circle>
      `;
    })
    .join('');

  const ticks = xScale.ticks
    .map((t) => {
      const px = xScale.map(t);
      return `<text x="${px.toFixed(1)}" y="${height - 4}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#64748b">${t}%</text>`;
    })
    .join('');

  return `
    <svg class="disp-mini-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Account margin spread">
      <rect x="${x0}" y="12" width="${x1 - x0}" height="28" rx="6" fill="#ffffff" stroke="#dbe2ee" />
      <rect x="${x0}" y="12" width="${Math.max(0, xRed - x0).toFixed(1)}" height="28" rx="6" fill="rgba(200,30,30,0.07)" />
      <line x1="${xRed.toFixed(1)}" y1="10" x2="${xRed.toFixed(1)}" y2="42" stroke="#c81e1e" stroke-width="1.3" stroke-dasharray="3 2.5" />
      <text x="${xRed.toFixed(1)}" y="9" text-anchor="middle" font-size="9" font-weight="800" fill="#c81e1e">${redThreshold}%</text>
      <line x1="${lo.toFixed(1)}" y1="${cy}" x2="${hi.toFixed(1)}" y2="${cy}" stroke="${dispItem.hasBelowFloor ? '#c81e1e' : '#d97706'}" stroke-width="3" stroke-opacity="0.65" stroke-linecap="round" />
      ${dots}
      ${ticks}
    </svg>
  `;
}

/**
 * Rich HTML tooltip content for hovering over a dot or row in the dispersion chart.
 */
export function buildDispersionTooltipHtml(item, accountId = null, settings = { redThreshold: 40 }) {
  if (!item) return '';
  const redTh = Number(settings?.redThreshold) || 40;
  const focusTier = accountId ? item.tiers.find((t) => t.accountId === accountId) : null;

  const tierRowsHtml = item.tiers
    .map((t) => {
      const isFocus = focusTier && t.accountId === focusTier.accountId;
      const mColor =
        t.simMargin == null
          ? '#94a3b8'
          : t.simMargin < redTh
            ? '#fca5a5'
            : t.simMargin >= (settings?.yellowThreshold || 45)
              ? '#86efac'
              : '#fcd34d';
      return `
        <div class="dtip-tier ${isFocus ? 'focus' : ''}">
          <span class="dtip-acct">
            <i style="background:${escSvg(t.accountColor || '#3b82f6')}"></i>
            ${escSvg(t.accountShort)}
            <small>${escSvg(priceSourceLabel(t.priceSource))}${t.cases > 0 ? ` · ${Math.round(t.cases)} cs` : ''}</small>
          </span>
          <span class="dtip-vals">
            <strong>$${t.simPrice.toFixed(2)}</strong>
            <em style="color:${mColor}">${t.simMargin != null ? t.simMargin.toFixed(1) + '%' : '—'}</em>
          </span>
        </div>
      `;
    })
    .join('');

  return `
    <div class="dtip-head">
      <div class="dtip-title">${escSvg(item.name)}${item.sku ? ` <span class="dtip-sku">(${escSvg(item.sku)})</span>` : ''}</div>
      <div class="dtip-meta">Shared BOM Cost: <strong>$${item.simCost.toFixed(2)}</strong> · Spread: <strong>Δ $${item.spreadUsd.toFixed(2)} (${item.spreadPts.toFixed(1)} pt)</strong></div>
    </div>
    <div class="dtip-list">${tierRowsHtml}</div>
    ${item.alignToHighestProfitLift >= 1 ? `<div class="dtip-opp">Aligning lower accounts to $${item.maxPrice.toFixed(2)} adds <strong>+${escSvg(fmtCompactUsd(item.alignToHighestProfitLift))}</strong> profit</div>` : ''}
    <div class="dtip-foot">Click to open Inspector &amp; adjust per-account prices</div>
  `;
}

/**
 * Generates a clean, read-only Wherefour price update checklist for clipboard copy.
 */
export function buildPriceFixChecklistText(items, options = {}) {
  const redThreshold = Number(options.redThreshold) || 40;
  const mode = options.mode || 'align_highest';
  const lines = [
    `Multi-Account Price Discrepancy Action Plan (${new Date().toLocaleDateString('en-US')})`,
    `Target: ${mode === 'lift_floor' ? `Lift under-${redThreshold}% accounts to ${redThreshold}% floor` : 'Align lower-priced accounts to highest account price'}`,
    `Note: Read-only checklist for manual update in Wherefour Price Tiers / Item Base Prices.`,
    `----------------------------------------------------------------------`,
  ];

  let totalLift = 0;
  let count = 0;
  for (const item of items || []) {
    if (!item.isMultiAccount) continue;
    const topPrice = item.highestTier?.simPrice ?? item.maxPrice;
    const floorP = item.floorPrice;
    const actions = [];
    for (const t of item.tiers) {
      const target =
        mode === 'lift_floor'
          ? floorP != null && floorP > t.simPrice + 0.004
            ? floorP
            : null
          : topPrice > t.simPrice + 0.004
            ? topPrice
            : null;
      if (target != null) {
        const diff = target - t.simPrice;
        const lift = t.cases > 0 ? diff * t.cases : 0;
        totalLift += lift;
        const usfBase = item.fg?.baseEffectivePrice || topPrice;
        const tierAdj = target - usfBase;
        const adjHint = t.isDefault
          ? `set Item Base Price to $${target.toFixed(2)}`
          : Math.abs(tierAdj) < 0.01
            ? `remove tier discount (match USF $${usfBase.toFixed(2)})`
            : `set Price Tier to ${tierAdj >= 0 ? '+' : '-'}$${Math.abs(tierAdj).toFixed(2)} vs USF ($${target.toFixed(2)})`;
        actions.push(
          `  - ${t.accountName}: $${t.simPrice.toFixed(2)} (${t.simMargin != null ? t.simMargin.toFixed(1) + '%' : '—'}) -> $${target.toFixed(2)} (+$${diff.toFixed(2)}/cs${lift >= 1 ? `, +$${Math.round(lift).toLocaleString('en-US')} profit` : ''}) [${adjHint}]`
        );
      }
    }
    if (actions.length) {
      count++;
      lines.push(
        ``,
        `${count}. ${item.name}${item.sku ? ` (SKU ${item.sku})` : ''} — BOM Cost $${item.simCost.toFixed(2)} · Gap Δ $${item.spreadUsd.toFixed(2)} / ${item.spreadPts.toFixed(1)} pt`,
        ...actions
      );
    }
  }

  if (count === 0) {
    lines.push('', 'No accounts require adjustment under this rule.');
  } else if (totalLift >= 1) {
    lines.push('', `Estimated Total Profit Gain (active sales window): +$${Math.round(totalLift).toLocaleString('en-US')}`);
  }
  return lines.join('\n');
}
