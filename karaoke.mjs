const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

function* wordRanges(value) {
  if (segmenter) {
    for (const { index, segment, isWordLike } of segmenter.segment(value)) {
      if (isWordLike || emoji.test(segment)) yield [index, index + segment.length];
    }
    return;
  }
  const words = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*|\p{Regional_Indicator}{1,2}|\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*)*/gu;
  for (const match of value.matchAll(words)) yield [match.index, match.index + match[0].length];
}

function markersIn(line) {
  const markers = [];
  let depth = 0;
  let start = 0;
  for (const match of line.matchAll(/\[\[|\]\]/g)) {
    if (match[0] === '[[') {
      if (depth === 0) start = match.index;
      depth++;
      continue;
    }
    if (!depth) continue;
    depth--;
    const end = match.index + 2;
    if (depth || line[start - 1] === '[' || line[end] === ']') continue;
    const name = line.slice(start + 2, match.index);
    if (name === 'title') markers.push({ start, end, cue: { title: true } });
    else if (/^topic:[1-9]\d*$/.test(name)) {
      const number = Number(name.slice(6));
      if (Number.isSafeInteger(number)) markers.push({ start, end, cue: { topicIndex: number - 1 } });
    }
  }
  return markers;
}

function isMarkerLine(line, hits) {
  if (!hits.length) return false;
  let end = 0;
  for (const hit of hits) {
    if (line.slice(end, hit.start).trim()) return false;
    end = hit.end;
  }
  return !line.slice(end).trim();
}

export function parsePrompterScript(source) {
  if (!source.includes('[[')) return { text: source, cues: [] };
  const physicalLines = source.split(/(\r\n|[\r\n\u2028\u2029])/u);
  const markers = [];
  let text = '';
  let separator = '';
  for (let i = 0; i < physicalLines.length; i += 2) {
    const line = physicalLines[i];
    const hits = markersIn(line);
    if (isMarkerLine(line, hits)) {
      for (const hit of hits) markers.push({ offset: text.length, cue: hit.cue });
      continue;
    }
    text += separator;
    separator = physicalLines[i + 1] || '';
    let cursor = 0;
    for (let j = 0; j < hits.length;) {
      const first = j++;
      while (j < hits.length && !line.slice(hits[j - 1].end, hits[j].start).trim()) j++;
      const left = line.slice(cursor, hits[first].start);
      const before = left.trimEnd();
      const end = hits[j - 1].end;
      const after = line.slice(end).trimStart();
      cursor = line.length - after.length;
      const leftSpace = left.slice(before.length);
      const rightSpace = line.slice(end, cursor);
      let gap = leftSpace || rightSpace;
      if (!before) gap = leftSpace;
      else if (!after) gap = rightSpace;
      else if (!rightSpace && /^[,.;:!?%)\]}]/u.test(after)) gap = '';
      text += before + gap;
      for (let k = first; k < j; k++) markers.push({ offset: text.length, cue: hits[k].cue });
    }
    text += line.slice(cursor);
  }
  const cues = [];
  if (!markers.length) return { text, cues };
  let next = 0;
  let wordCount = 0;
  for (const [, end] of wordRanges(text)) {
    // A marker inserted inside a word cues that word; one at its end cues the next.
    while (next < markers.length && markers[next].offset < end) {
      cues.push({ position: wordCount, ...markers[next++].cue });
    }
    if (next === markers.length) break;
    wordCount++;
  }
  while (next < markers.length) cues.push({ position: wordCount, ...markers[next++].cue });
  return { text, cues };
}

export function createKaraokeReader(viewport, text) {
  let script;
  let firstNode;
  let words = [];
  let lines = [];
  let current = -1;
  let measured = false;
  let manualAnchor = null;

  function setText(value) {
    if (script === value && firstNode === text.firstChild) return;
    script = value;
    words = [];
    current = -1;
    measured = false;
    manualAnchor = null;
    const fragment = document.createDocumentFragment();
    let end = 0;
    for (const [start, nextEnd] of wordRanges(value)) {
      if (end < start) fragment.append(value.slice(end, start));
      const word = document.createElement('span');
      word.className = 'prompter-word';
      word.textContent = value.slice(start, nextEnd);
      words.push({ word, line: 0 });
      fragment.append(word);
      end = nextEnd;
    }
    if (end < value.length) fragment.append(value.slice(end));
    text.replaceChildren(fragment);
    firstNode = text.firstChild;
  }

  function measure() {
    lines = [];
    const height = viewport.clientHeight;
    measured = height > 0;
    if (!measured) return;
    const top = viewport.getBoundingClientRect().top + viewport.clientTop;
    const origin = viewport.scrollTop - top;
    const maxScroll = Math.max(0, viewport.scrollHeight - height);
    for (const [index, entry] of words.entries()) {
      const rect = entry.word.getClientRects()[0];
      if (!rect) continue;
      const center = rect.top + origin + rect.height / 2;
      // Fallback fonts can shift glyph boxes slightly within the same line.
      if (!lines.length || center - lines.at(-1).center > rect.height / 2) {
        const scroll = Math.max(0, Math.min(maxScroll, center - height / 2));
        lines.push({ index, center, scroll });
      }
      entry.line = lines.length - 1;
    }
  }

  // Position includes the fraction of the current word spent reading it.
  function render(position, follow = true) {
    if (!words.length) return;
    const index = Math.max(0, Math.min(words.length - 1, Math.floor(position)));
    if (index !== current) {
      if (current >= 0) words[current].word.classList.remove('is-current');
      words[index].word.classList.add('is-current');
      current = index;
    }
    if (!follow) {
      manualAnchor = { index, scroll: viewport.scrollTop };
      return;
    }
    if (!measured) measure();
    if (!lines.length) return;
    const line = lines[words[index].line];
    if (position === 0) manualAnchor = null;
    const manualLine = manualAnchor && lines[words[manualAnchor.index].line];
    // Let a wheel or touch gesture place the current line, including while playback resumes.
    if (manualLine === line) return;
    let scroll = line.scroll;
    if (index === line.index && index > 0) {
      // Ease into the new line over the first half of its first word.
      const part = Math.max(0, Math.min(1, (position - index) * 2));
      const ease = part * part * (3 - 2 * part);
      const previous = lines[words[index - 1].line];
      const from = manualLine === previous ? manualAnchor.scroll : previous.scroll;
      scroll = from + (scroll - from) * ease;
      if (part === 1) manualAnchor = null;
    } else manualAnchor = null;
    if (Math.abs(viewport.scrollTop - scroll) > 0.5) viewport.scrollTop = scroll;
  }

  function positionForScroll(position) {
    if (!measured) measure();
    if (!lines.length) return 0;
    const center = viewport.scrollTop + viewport.clientHeight / 2;
    // Seek by line without scanning an entire script on each touch or wheel event.
    let low = 0;
    let high = lines.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (center > (lines[mid].center + lines[mid + 1].center) / 2) low = mid + 1;
      else high = mid;
    }
    const line = viewport.scrollTop <= 0 ? 0 : low;
    const index = Math.max(0, Math.min(words.length - 1, Math.floor(position)));
    return words[index].line === line ? position : lines[line].index;
  }

  return { setText, measure, render, positionForScroll, get limit() { return words.length; } };
}
