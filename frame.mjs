export const WIDTH = 1920;
export const HEIGHT = 1080;
export const peerOpacity = 0.66;

const sans = '"Segoe UI", -apple-system, BlinkMacSystemFont, Arial, sans-serif';
const bylineFont = '400 23px ' + sans;
const tallyFont = '600 21px ' + sans;
const elapsedFont = '500 21px Consolas, "SFMono-Regular", ui-monospace, monospace';
const titleInk = '#FAF9F6';
const metaInk = '#F1F0ED';
const backingInk = 'rgba(0, 0, 0, 0.58)';
const insetX = Math.round(WIDTH * 0.05);
const insetY = Math.round(HEIGHT * 0.05);
const hudInset = 22;
const hudColumn = 840;
const bylineEndPad = 12;
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
const outlineCache = new WeakMap();
const spotlightCache = new WeakMap();
const bylineCache = new WeakMap();
const inlineFont = '700 23px ' + sans;
const lowerPadY = 12;
const lowerPanelGap = 14;
let fontRevision = 0;
const fontSet = globalThis.document?.fonts ?? globalThis.fonts;
fontSet?.addEventListener?.('loadingdone', () => { fontRevision++; });
fontSet?.addEventListener?.('loadingerror', () => { fontRevision++; });

function characters(text) {
  return segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text);
}

function wrapText(ctx, text, limit, maxLines = Infinity) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/u)) {
    const candidate = line ? line + ' ' + word : word;
    if (ctx.measureText(candidate).width <= limit) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    if (lines.length === maxLines) return lines;
    line = word;
    if (ctx.measureText(word).width > limit) {
      line = '';
      for (const char of characters(word)) {
        if (line && ctx.measureText(line + char).width > limit) {
          lines.push(line);
          if (lines.length === maxLines) return lines;
          line = '';
        }
        line += char;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawBackground(ctx, image, backgroundColor) {
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (!image) return;
  const width = image.videoWidth ?? image.naturalWidth ?? image.width;
  const height = image.videoHeight ?? image.naturalHeight ?? image.height;
  if (!(width > 0 && height > 0)) return;
  const scale = Math.max(WIDTH / width, HEIGHT / height);
  const cropWidth = WIDTH / scale;
  const cropHeight = HEIGHT / scale;
  ctx.drawImage(image, (width - cropWidth) / 2, (height - cropHeight) / 2, cropWidth, cropHeight, 0, 0, WIDTH, HEIGHT);
}

function drawHudPanel(ctx, x, y, width, height, { opacity = 1, side = 'left', markerY = null, markerOpacity = 1 } = {}) {
  if (width <= 0 || height <= 0 || opacity <= 0) return;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.fillStyle = backingInk;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, Math.min(4, width / 2, height / 2));
  ctx.fill();
  const inward = side === 'right' ? -1 : 1;
  const railX = side === 'right' ? x + width + 17 : x - 17;
  const pad = Math.min(5, height / 2);
  const centre = markerY === null ? y + height / 2 : Math.max(y + pad, Math.min(y + height - pad, markerY));
  const marker = markerY === null ? 0 : Math.max(0, Math.min(1, markerOpacity));
  // The caps extend from the pointer as the associated panel appears.
  const top = centre + (y + 2 - centre) * opacity;
  const bottom = centre + (y + height - 2 - centre) * opacity;
  ctx.beginPath();
  ctx.moveTo(railX + inward * 7, top);
  ctx.lineTo(railX, top);
  if (marker) {
    ctx.lineTo(railX, Math.max(top, centre - 7 * marker));
    ctx.moveTo(railX, Math.min(bottom, centre + 7 * marker));
  }
  ctx.lineTo(railX, bottom);
  ctx.lineTo(railX + inward * 7, bottom);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(241, 240, 224, 0.78)';
  ctx.stroke();
  if (marker) {
    ctx.globalAlpha = opacity * marker;
    ctx.beginPath();
    ctx.moveTo(railX, centre - 4);
    ctx.lineTo(railX + inward * 7, centre);
    ctx.lineTo(railX, centre + 4);
    ctx.closePath();
    ctx.lineWidth = 2.25;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.56)';
    ctx.stroke();
    ctx.fillStyle = '#edead8';
    ctx.fill();
  }
  ctx.restore();
}

function drawText(ctx, text, x, baseline, font, ink) {
  ctx.font = font;
  ctx.fillStyle = ink;
  ctx.fillText(text, x, baseline);
}

function drawSeparator(ctx, centreX, baseline) {
  ctx.fillStyle = metaInk;
  ctx.beginPath();
  ctx.arc(centreX, baseline - 6.5, 1.75, 0, 2 * Math.PI);
  ctx.fill();
}

function withEllipsis(ctx, line, limit) {
  const tail = characters(line);
  while (tail.length && ctx.measureText(tail.join('') + '…').width > limit) tail.pop();
  return tail.join('').trimEnd() + '…';
}

function textMetrics(ctx, strings, size) {
  let ascent = Math.ceil(size * 0.75);
  let descent = Math.ceil(size * 0.17);
  for (const text of strings) {
    const metric = ctx.measureText(text);
    ascent = Math.max(ascent, Math.ceil(metric.actualBoundingBoxAscent || 0));
    descent = Math.max(descent, Math.ceil(metric.actualBoundingBoxDescent || 0));
  }
  return { ascent, descent, step: ascent + descent + 4 };
}

function layoutOutline(ctx, topics, activeTopic, available) {
  const source = Array.isArray(topics) ? topics : [];
  const previous = outlineCache.get(ctx);
  if (previous && previous.available === available && (!previous.usesFallback || previous.fallback === activeTopic) &&
      previous.revision === fontRevision && previous.source.length === source.length &&
      source.every((text, index) => text === previous.source[index])) return previous.layout;

  const items = [];
  source.forEach((value, index) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text) items.push({ text, index });
  });
  const usesFallback = !items.length;
  if (usesFallback && typeof activeTopic === 'string' && activeTopic.trim()) {
    items.push({ text: activeTopic.trim(), index: 0 });
  }
  // Derive every row from bold metrics so selection and alpha cannot change layout.
  const size = items.length === 1 ? 32 : 27;
  ctx.font = '700 ' + size + 'px ' + sans;
  const measure = hudColumn - 2 * hudInset;
  const wrapped = items.map(item => wrapText(ctx, item.text, measure, 4));
  const metrics = textMetrics(ctx, wrapped.flat(), size);
  const lineStep = metrics.ascent + metrics.descent + 6;
  const groupGap = Math.max(6, 43 - lineStep);
  const groupSpace = Math.max(0, items.length - 1) * groupGap;
  const lineCounts = items.map(() => 1);
  // Give every heading one row before allocating second and third lines.
  let spare = items.length <= 5 ? Math.floor((available / 2 + 6 - groupSpace) / lineStep) - items.length : 2 * items.length;
  for (let limit = 2; limit <= 3 && spare > 0; limit++) {
    for (let i = 0; i < wrapped.length && spare > 0; i++) {
      if (wrapped[i].length >= limit) { lineCounts[i]++; spare--; }
    }
  }
  let offset = 0;
  const groups = items.map((item, index) => {
    const lines = wrapped[index].slice(0, lineCounts[index]);
    if (wrapped[index].length > lines.length) lines[lines.length - 1] = withEllipsis(ctx, lines.at(-1), measure);
    const positions = lines.map(text => {
      const baseline = offset + metrics.ascent;
      offset += lineStep;
      return { text, baseline };
    });
    offset += groupGap;
    return { index: item.index, text: item.text, positions };
  });
  const height = Math.max(0, offset - groupGap - 6);
  // Reserve room both above and below the focus row so shorter lists fit at either end.
  const windowBelow = Math.min(height, available / 2);
  const font = size + 'px ' + sans;
  const layout = {
    groups, ascent: metrics.ascent, descent: metrics.descent, windowBelow,
    bold: '700 ' + font, regular: '400 ' + font
  };
  outlineCache.set(ctx, { available, usesFallback, fallback: activeTopic, source: [...source], revision: fontRevision, layout });
  return layout;
}

function layoutSpotlight(ctx, text) {
  const font = '700 40px ' + sans;
  const width = hudColumn;
  const textWidth = width - 2 * hudInset;
  let layout = spotlightCache.get(ctx);
  if (!layout || layout.text !== text || layout.revision !== fontRevision) {
    ctx.font = font;
    const lines = wrapText(ctx, text, textWidth, 4);
    if (lines.length > 3) lines.splice(2, 2, withEllipsis(ctx, lines[2], textWidth));
    const metrics = textMetrics(ctx, lines, 40);
    const step = metrics.ascent + metrics.descent + 8;
    const textHeight = (lines.length - 1) * step + metrics.ascent + metrics.descent;
    const height = textHeight + 28;
    const top = (HEIGHT - height) / 2;
    layout = { text, revision: fontRevision, font, lines, width, top, bottom: top + height,
      step, baseline: top + 14 + metrics.ascent };
    spotlightCache.set(ctx, layout);
  }
  return layout;
}

function drawSpotlight(ctx, layout, alpha) {
  drawHudPanel(ctx, insetX - hudInset, layout.top, layout.width, layout.bottom - layout.top,
    { opacity: alpha, markerY: HEIGHT / 2 });
  ctx.globalAlpha = alpha;
  layout.lines.forEach((line, index) => {
    drawText(ctx, line, insetX, layout.baseline + index * layout.step, layout.font, titleInk);
  });
}

function layoutByline(ctx, entry, researcher, location, topic = '') {
  const cache = bylineCache.get(ctx) ?? {};
  const slot = topic ? 'inline' : 'plain';
  for (const last of [cache[slot], topic && cache.previous]) {
    if (last && last.entry === entry && last.researcher === researcher && last.location === location &&
        last.topic === topic && last.revision === fontRevision) return last.layout;
  }
  const number = String(entry ?? '').trim();
  const values = [
    { key: 'entry', text: number ? 'Log ' + number : '' },
    { key: 'topic', text: topic },
    { key: 'researcher', text: String(researcher ?? '').trim(), icon: 'person' },
    { key: 'location', text: String(location ?? '').trim(), icon: 'pin' }
  ];
  const rows = [];
  const fieldCount = values.filter(field => field.key !== 'topic' && field.text).length;
  const plainWidth = fieldCount > 1 ? hudColumn : hudColumn / 2;
  const wrapWidth = topic ? (fieldCount > 1 ? 1440 : hudColumn) : plainWidth;
  const rowLimit = wrapWidth - 2 * hudInset;
  let row = { parts: [], width: 0 };
  for (const { key, text, icon } of values) {
    if (!text) continue;
    const title = key === 'topic';
    ctx.font = title ? inlineFont : bylineFont;
    const indent = icon ? 22 : 0;
    const inline = title && row.parts.length && row.width + 26 <= rowLimit - 260;
    const hanging = inline ? row.width + 26 : 0;
    const limit = title ? Math.min(1200, rowLimit - hanging) : plainWidth - 2 * hudInset - indent;
    const lines = wrapText(ctx, text, limit, title ? 4 : Infinity);
    if (title && lines.length > 3) lines.splice(2, 2, withEllipsis(ctx, lines[2], limit));
    for (const [index, line] of lines.entries()) {
      const measure = ctx.measureText(line);
      const length = indent + measure.width;
      if (row.parts.length && (index > 0 || (!inline && lines.length > 1) || row.width + 26 + length > rowLimit)) {
        rows.push(row);
        row = { parts: [], width: index > 0 ? hanging : 0 };
      }
      if (row.parts.length) {
        row.parts.push({ key: key + '-separator', separator: true, width: 7, x: row.width + 10 });
        row.width += 26;
      }
      row.parts.push({
        key: key + index, title, text: line, width: measure.width, x: row.width + indent, icon: index === 0 ? icon : null
      });
      row.width += length;
    }
  }
  if (row.parts.length) rows.push(row);
  ctx.font = bylineFont;
  const parts = rows.flatMap(row => row.parts);
  const metrics = textMetrics(ctx, parts.filter(part => !part.title && !part.separator).map(part => part.text), 23);
  if (topic) {
    ctx.font = inlineFont;
    const bold = textMetrics(ctx, parts.filter(part => part.title).map(part => part.text), 23);
    metrics.ascent = Math.max(metrics.ascent, bold.ascent);
    metrics.step = metrics.ascent + Math.max(metrics.descent, bold.descent) + 4;
  }
  const leading = 10;
  metrics.step += leading - 4;
  const height = rows.length ? rows.length * metrics.step - leading : 0;
  rows.forEach((row, i) => {
    for (const part of row.parts) {
      part.x += insetX;
      part.y = HEIGHT - insetY - lowerPadY - height + metrics.ascent + i * metrics.step;
    }
  });
  const layout = {
    parts, keys: new Map(parts.map(part => [part.key, part])), title: parts.filter(part => part.title),
    height, panelWidth: rows.length ? hudInset + Math.ceil(Math.max(...rows.map(row => row.width))) + bylineEndPad : 0
  };
  if (topic) cache.previous = cache[slot];
  cache[slot] = { entry, researcher, location, topic, revision: fontRevision, layout };
  bylineCache.set(ctx, cache);
  return layout;
}

function toward(from, to, progress) {
  return from + (to - from) * progress;
}

function scrollPosition(groups, position) {
  const next = groups.findIndex(group => group.index >= position);
  if (next < 0) return { low: groups.at(-1), high: groups.at(-1), phase: 0 };
  const high = groups[next];
  if (!next || high.index === position) return { low: high, high, phase: 0 };
  const low = groups[next - 1];
  return { low, high, phase: (position - low.index) / (high.index - low.index) };
}

function drawStack(ctx, outline, pose, stackBottom, expansion, contextAlpha, spotlight, spotlightLayout, highlightTopic) {
  const { low, high, phase } = pose;
  const offset = toward(low.positions[0].baseline, high.positions[0].baseline, phase);
  const original = stackBottom - outline.windowBelow + outline.ascent - offset;
  const normalTop = Math.max(insetY + 54, stackBottom - 2 * outline.windowBelow - 2,
    original + outline.groups[0].positions[0].baseline - outline.ascent) - lowerPadY;
  const normalBottom = Math.min(stackBottom, original + outline.groups.at(-1).positions.at(-1).baseline + outline.descent) + lowerPadY;
  const sharedSpace = spotlightLayout && normalTop < spotlightLayout.bottom + lowerPanelGap && normalBottom > spotlightLayout.top - lowerPanelGap;
  // When a full list occupies the cue's space, fade it out before changing its window.
  const swap = 0.22;
  const cueAlpha = sharedSpace ? Math.max(0, (spotlight - swap) / (1 - swap)) : spotlight;
  const stackStrength = !sharedSpace ? 1 : spotlight <= swap ? 1 - spotlight / swap : Math.min(1, (spotlight - swap) / swap);
  const spotlightFloor = sharedSpace && cueAlpha > 0 ? spotlightLayout.bottom + lowerPanelGap + lowerPadY : 0;
  const roomBelow = Math.max(0, (stackBottom - spotlightFloor) / 2);
  const windowBelow = spotlightFloor ? Math.min(outline.windowBelow, roomBelow) : outline.windowBelow;
  const anchor = stackBottom - windowBelow + outline.ascent;
  const top = Math.max(insetY + 54, spotlightFloor, stackBottom - 2 * windowBelow - 2);
  if (stackBottom <= top || !stackStrength) return { cueAlpha, panelTop: null };
  const peerBacking = Math.min(expansion, contextAlpha / peerOpacity);
  const selectedAlpha = expansion * (1 - spotlight);
  const visible = [];
  let panelAlpha = 0;
  for (const group of outline.groups) {
    const emphasis = highlightTopic ? (group === low ? 1 - phase : group === high ? phase : 0) : 0;
    const alpha = toward(contextAlpha, selectedAlpha, emphasis) * stackStrength;
    if (!alpha) continue;
    const font = emphasis === 0 ? outline.regular : emphasis === 1 ? outline.bold :
      Math.round(400 + 300 * emphasis) + outline.regular.slice(3);
    for (const line of group.positions) {
      const y = anchor + line.baseline - offset;
      if (y + outline.descent < top || y - outline.ascent > stackBottom) continue;
      visible.push({ text: line.text, y, font, alpha });
      panelAlpha = Math.max(panelAlpha, toward(peerBacking, selectedAlpha, emphasis) * stackStrength);
    }
  }
  if (!visible.length) return { cueAlpha, panelTop: null };
  const first = Math.max(top, visible[0].y - outline.ascent);
  const last = Math.min(stackBottom, visible.at(-1).y + outline.descent);
  const marker = anchor - (outline.ascent - outline.descent) / 2;
  drawHudPanel(ctx, insetX - hudInset, first - lowerPadY, hudColumn, last - first + 2 * lowerPadY, {
    opacity: panelAlpha, markerY: highlightTopic && marker >= first && marker <= last ? marker : null,
    markerOpacity: Math.min(1, selectedAlpha * stackStrength / panelAlpha)
  });
  ctx.save();
  ctx.beginPath();
  ctx.rect(insetX - 2, first, hudColumn - 2 * hudInset + 4, last - first + 1);
  ctx.clip();
  for (const line of visible) {
    ctx.globalAlpha = line.alpha;
    drawText(ctx, line.text, insetX, line.y, line.font, titleInk);
  }
  ctx.restore();
  return { cueAlpha, panelTop: first - lowerPadY };
}

function positionMetadata(plain, low, high, phase, fold) {
  const keys = new Set([...plain.keys.keys(), ...low.keys.keys(), ...high.keys.keys()]);
  const result = [];
  for (const key of keys) {
    const base = plain.keys.get(key);
    const a = low.keys.get(key);
    const b = high.keys.get(key);
    const part = base ?? a ?? b;
    if (part.title) continue;
    const first = a ?? b ?? base;
    const last = b ?? a ?? base;
    const x = toward(first.x, last.x, phase);
    const y = toward(first.y, last.y, phase);
    const alpha = toward(base ? 1 : 0, toward(a ? 1 : 0, b ? 1 : 0, phase), fold);
    if (alpha > 0) result.push({ part, x: toward(base?.x ?? x, x, fold), y: toward(base?.y ?? y, y, fold), alpha });
  }
  return result;
}

function inlineRoll(low, high, phase) {
  const a = low.title[0];
  const b = high.title[0];
  const baseline = toward(a.y, b.y, phase);
  const left = toward(a.x, b.x, phase);
  const depthA = low.title.at(-1).y - a.y;
  const depthB = high.title.at(-1).y - b.y;
  const travel = Math.max(depthA, depthB) + 36;
  const runs = [];
  function add(layout, origin, delta) {
    for (const part of layout.title) {
      runs.push({ part, x: left + part.x - origin.x, y: baseline + part.y - origin.y + delta });
    }
  }
  add(low, a, -phase * travel);
  if (phase > 0) add(high, b, (1 - phase) * travel);
  return { runs, top: baseline - 26, bottom: baseline + toward(depthA, depthB, phase) + 9 };
}

function drawInlineRoll(ctx, roll, alpha, metadata) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(insetX - 5, roll.top, WIDTH - 2 * insetX + 10, roll.bottom - roll.top);
  ctx.clip();
  // Keep the rolling glyphs inside their slot as adjacent byline fields make room.
  for (const { part, x, y } of metadata) {
    const icon = part.icon ? 22 : 0;
    ctx.beginPath();
    ctx.rect(0, 0, WIDTH, HEIGHT);
    ctx.rect(x - icon - 3, y - 24, part.width + icon + 6, 32);
    ctx.clip('evenodd');
  }
  ctx.globalAlpha = alpha;
  for (const { part, x, y } of roll.runs) drawText(ctx, part.text, x, y, inlineFont, titleInk);
  ctx.restore();
}

function drawBylinePanel(ctx, panel, metadata, roll, inlineAlpha) {
  if (!panel.opacity) return;
  const left = insetX - hudInset;
  const marker = roll ? roll.top + 17 : null;
  drawHudPanel(ctx, left, panel.top, panel.width, panel.height, {
    opacity: panel.opacity,
    markerY: marker === null ? null : Math.max(panel.top + 12, Math.min(panel.top + panel.height - 12, marker)),
    markerOpacity: inlineAlpha / panel.opacity
  });
  ctx.save();
  ctx.beginPath();
  ctx.rect(insetX - 1, panel.top + lowerPadY, panel.width - hudInset - bylineEndPad + 3, panel.height - 2 * lowerPadY + 1);
  ctx.clip();
  if (roll) drawInlineRoll(ctx, roll, inlineAlpha, metadata);
  for (const { part, x, y, alpha } of metadata) drawBylinePart(ctx, part, x, y, alpha);
  ctx.restore();
}

function drawBylinePart(ctx, part, x, y, alpha) {
  if (!alpha) return;
  ctx.globalAlpha = alpha;
  if (part.separator) {
    drawSeparator(ctx, x + 2.5, y);
    return;
  }
  if (part.icon) drawIcon(ctx, part.icon, x - 22, y);
  drawText(ctx, part.text, x, y, bylineFont, metaInk);
}

function drawIcon(ctx, kind, x, baseline) {
  const y = baseline - 9;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  if (kind === 'person') {
    ctx.arc(8, -3, 3.2, 0, 2 * Math.PI);
    ctx.moveTo(1.5, 7);
    ctx.bezierCurveTo(1.5, 0, 14.5, 0, 14.5, 7);
  } else {
    ctx.moveTo(8, 8);
    ctx.bezierCurveTo(6.5, 6, 2, 2, 2, -2);
    ctx.bezierCurveTo(2, -10, 14, -10, 14, -2);
    ctx.bezierCurveTo(14, 2, 9.5, 6, 8, 8);
    ctx.moveTo(10, -2);
    ctx.arc(8, -2, 2, 0, 2 * Math.PI);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = metaInk;
  ctx.lineWidth = 1.7;
  ctx.stroke();
  ctx.restore();
}

function drawTimeRail(ctx, timeText, dateText, elapsedText) {
  const right = WIDTH - insetX + hudInset;
  const timeWidth = 292;
  const timeLeft = right - timeWidth;
  // Keep the rail stationary as digits change within the same time format.
  const left = timeLeft - (elapsedText ? 84 + 13 * elapsedText.length : 0);
  const top = insetY - 10;
  const height = 48;
  const centre = top + height / 2;
  drawHudPanel(ctx, left, top, right - left, height, { side: 'right', markerY: centre });
  ctx.font = bylineFont;
  const clockWidth = ctx.measureText(timeText).width;
  const dateWidth = ctx.measureText(dateText).width;
  const gap = 4 * ctx.measureText(' ').width + 5;
  const clockX = timeLeft + (timeWidth - clockWidth - gap - dateWidth) / 2;
  const baseline = centre + 8;
  drawText(ctx, timeText, clockX, baseline, bylineFont, metaInk);
  drawSeparator(ctx, clockX + clockWidth + gap / 2, baseline);
  drawText(ctx, dateText, clockX + clockWidth + gap, baseline, bylineFont, metaInk);
  if (elapsedText) {
    ctx.fillStyle = 'rgba(241, 240, 224, 0.34)';
    ctx.fillRect(timeLeft, top + 12, 1, height - 24);
    ctx.beginPath();
    ctx.arc(left + 20, centre, 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = '#F26B63';
    ctx.fill();
    drawText(ctx, 'REC', left + 33, centre + 7.5, tallyFont, titleInk);
    ctx.save();
    ctx.textAlign = 'right';
    drawText(ctx, elapsedText, timeLeft - 12, centre + 7.5, elapsedFont, titleInk);
    ctx.restore();
  }
}

function twoDigits(number) {
  return String(number).padStart(2, '0');
}

function elapsedStamp(milliseconds) {
  const seconds = Number.isFinite(milliseconds) ? Math.max(0, Math.floor(milliseconds / 1000)) : 0;
  const hours = Math.floor(seconds / 3600);
  const clock = twoDigits(Math.floor(seconds / 60) % 60) + ':' + twoDigits(seconds % 60);
  return hours ? hours + ':' + clock : clock;
}

export function renderFrame(ctx, {
  entry = '001', location = '', researcher = '', now = new Date(), image = null, backgroundColor = '#1c2b30',
  recordIndicator = true, elapsedMs = 0, activeTopic = '', selectedTitle = '', topics = [], activeIndex = 0, contextOpacity,
  spotlightProgress = 0, outlineExpansion = 1, scrollFromIndex, scrollProgress = 1
} = {}) {
  const timeText = [now.getHours(), now.getMinutes(), now.getSeconds()].map(twoDigits).join(':');
  const elapsedText = recordIndicator ? elapsedStamp(elapsedMs) : '';
  const dateText = [twoDigits(now.getDate()), twoDigits(now.getMonth() + 1), String(now.getFullYear()).padStart(4, '0')].join('/');
  ctx.save();
  try {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'transparent';
    drawBackground(ctx, image, backgroundColor);
    drawTimeRail(ctx, timeText, dateText, elapsedText);

    const plain = layoutByline(ctx, entry, researcher, location);
    const bottom = HEIGHT - insetY;
    const available = bottom - plain.height - 3 * lowerPadY - lowerPanelGap - (insetY + 54);
    const title = typeof selectedTitle === 'string' ? selectedTitle.trim() : '';
    const outline = layoutOutline(ctx, topics, title ? '' : activeTopic, Math.max(1, available));
    const requested = Number.isFinite(activeIndex) ? Math.trunc(activeIndex) : 0;
    const selected = outline.groups.find(group => group.index >= requested) ?? outline.groups.at(-1);
    const progress = Number.isFinite(spotlightProgress) ? Math.max(0, Math.min(1, spotlightProgress)) : 0;
    const expansion = Number.isFinite(outlineExpansion) ? Math.max(0, Math.min(1, outlineExpansion)) : 1;
    const contextAlpha = Number.isFinite(contextOpacity) ? Math.max(0, Math.min(1, contextOpacity)) : title ? peerOpacity * expansion : 0;
    const fold = title ? 1 : selected ? 1 - expansion : 0;
    const target = selected?.index ?? 0;
    const source = Number.isFinite(scrollFromIndex) ? scrollFromIndex : target;
    const scroll = Number.isFinite(scrollProgress) ? Math.max(0, Math.min(1, scrollProgress)) : 1;
    const pose = scrollPosition(outline.groups, toward(source, target, scroll));
    const lowText = title || pose.low?.text;
    const low = lowText ? layoutByline(ctx, entry, researcher, location, lowText) : plain;
    const high = !title && selected && pose.high !== pose.low ? layoutByline(ctx, entry, researcher, location, pose.high.text) : low;
    const bylinePhase = title ? 0 : pose.phase;
    const inlineAlpha = fold * (1 - progress);
    const metadata = positionMetadata(plain, low, high, bylinePhase, inlineAlpha);
    const roll = inlineAlpha ? inlineRoll(low, high, bylinePhase) : null;
    const inlineHeight = toward(low.height, high.height, bylinePhase);
    const inlineWidth = toward(low.panelWidth, high.panelWidth, bylinePhase);
    const panel = {
      opacity: plain.parts.length ? 1 : inlineAlpha,
      width: plain.parts.length ? toward(plain.panelWidth, inlineWidth, inlineAlpha) : inlineWidth,
      height: 2 * lowerPadY + (plain.parts.length ? toward(plain.height, inlineHeight, inlineAlpha) : inlineHeight)
    };
    panel.top = bottom - panel.height;
    const cueText = title || selected?.text;
    const spotlightLayout = progress && cueText ? layoutSpotlight(ctx, cueText) : null;
    // A densely wrapped byline can share the cue's vertical band. Keep every row inside the remaining space.
    const fit = spotlightLayout ? Math.min(1, (bottom - spotlightLayout.bottom - lowerPanelGap) / panel.height) : 1;
    const outlineBottom = bottom - panel.height * fit - lowerPanelGap - lowerPadY;
    const { cueAlpha, panelTop } = selected && expansion ?
      drawStack(ctx, outline, pose, outlineBottom, expansion, contextAlpha, progress, spotlightLayout, !title) : { cueAlpha: progress, panelTop: null };
    ctx.save();
    if (fit < 1) {
      ctx.translate(0, bottom);
      ctx.scale(1, fit);
      ctx.translate(0, -bottom);
    }
    drawBylinePanel(ctx, panel, metadata, roll, inlineAlpha);
    ctx.restore();
    if (spotlightLayout && cueAlpha) drawSpotlight(ctx, spotlightLayout, cueAlpha);
    const height = Math.max(64, bottom - (panelTop ?? bottom), panel.opacity ? panel.height * fit : 0);
    const width = Math.max(140, panelTop === null ? 0 : hudColumn, panel.opacity ? panel.width : 0);
    // The lower-overlay bounds include the 17px outboard rail and its line width.
    return { x: insetX - hudInset - 20, y: bottom - height, width: width + 20, height, timeText, dateText, elapsedText };
  } finally {
    ctx.restore();
  }
}
