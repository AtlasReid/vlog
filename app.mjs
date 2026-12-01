import { peerOpacity, renderFrame } from './frame.mjs';
import { VideoCapture } from './capture.mjs';
import { createKaraokeReader, parsePrompterScript } from './karaoke.mjs';
import { blankSettings, prompterLayout, sampleSettings, settingsPrompt, timingDefaults, validTiming, validateSettings } from './settings.mjs';

const byId = id => document.getElementById(id);
const copyrightYear = byId('copyright-year');
const canvas = byId('frame');
const context = canvas.getContext('2d');
const entry = byId('entry');
const locationField = byId('location');
const researcher = byId('researcher');
const tally = byId('tally-preview');
const editor = byId('editor');
const editButton = byId('edit-card');
const fileInput = byId('still-file');
const status = byId('status');
const cameraSource = byId('camera-source');
const cameraButton = byId('enable-camera');
const muteButton = byId('mute-mic');
const muteLabel = byId('mute-label');
const pictureControls = document.querySelectorAll('input[name="camera-picture"]');
const recordButton = byId('record-log');
const recordLabel = byId('record-label');
const recordStatus = byId('record-status');
const cameraSetupHint = byId('camera-setup-hint');
const playback = byId('recorded-log');
const downloadLog = byId('download-log');
const restartApp = byId('restart-app');
const capture = new VideoCapture();
const outlineButton = byId('open-outline');
const outlinePanel = byId('outline-panel');
const outlineList = byId('outline-list');
const outlineRead = byId('outline-read');
const outlineEdit = byId('outline-edit');
const outlineText = byId('outline-text');
const titleInput = byId('outline-title-text');
const titleButton = byId('select-title');
const editOutline = byId('edit-outline');
const nextTopic = byId('next-topic');
const focusMode = byId('outline-focus');
const fullMode = byId('outline-full');
const spotlightButton = byId('spotlight-heading');
const holdSpotlightButton = byId('pin-spotlight');
const spotlightStatus = byId('spotlight-status');
const description = byId('frame-description');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const wideWorkspace = matchMedia('(min-width: 1000px) and (min-aspect-ratio: 16/9)');
const storageKey = 'atlasreid-video-log-details-v2';
const outlineKey = 'atlasreid-video-log-outline-v1';
const timingKey = 'atlasreid-video-log-animation-timing-v1';
const prompterKey = 'atlasreid-video-log-prompter-v1';
const referenceKey = 'atlasreid-video-log-reference-v1';
let builtinReference = readSaved(referenceKey) === 'harbour' ? 'harbour' : null;
let image = null;
let imageRequest = 0;
let tick;
let animationFrame;
let cameraState = 'idle';
let cameraPicture = 'live';
let frozenPicture = null;
let cameraGeneration = 0;
let recordingStartedAt = null;
let recordingUrl = null;
let preparingRestart = false;

function readSaved(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
const timing = { ...timingDefaults };
const savedTiming = readSaved(timingKey);
for (const key of Object.keys(timing)) {
  const value = savedTiming?.[key];
  if (validTiming(value)) timing[key] = value;
}
const saved = readSaved(storageKey);
const oldTitle = saved ? '' : readSaved('atlasreid-video-log-canvas-title-v1')?.title;
const initialEntry = typeof oldTitle === 'string' && oldTitle.trim() && oldTitle !== 'Video log' ? oldTitle : '001';
entry.value = typeof saved?.entry === 'string' ? saved.entry.slice(0, 96) : initialEntry.slice(0, 96);
locationField.value = typeof saved?.location === 'string' ? saved.location.slice(0, 96) : '';
researcher.value = typeof saved?.researcher === 'string' ? saved.researcher.slice(0, 96) : '';
tally.checked = saved?.recordIndicator !== false;
const savedOutline = readSaved(outlineKey);
let topics = Array.isArray(savedOutline?.topics)
  ? savedOutline.topics.filter(topic => typeof topic === 'string').map(topic => topic.trim()).filter(Boolean)
  : [];
let activeIndex = Number.isInteger(savedOutline?.activeIndex)
  ? Math.max(0, Math.min(savedOutline.activeIndex, topics.length - 1)) : 0;
let logTitle = typeof savedOutline?.title === 'string' ? savedOutline.title.trim().slice(0, titleInput.maxLength) : '';
let titleSelected = Boolean(logTitle && (!topics.length || savedOutline?.titleSelected === true));
let spotlightHeld = savedOutline?.spotlightHeld === true;
let mode = savedOutline?.mode === 'full' ? 'full' : 'focus';
focusMode.checked = mode === 'focus';
fullMode.checked = mode === 'full';
let revealStart = mode === 'focus' && topics.length > 1 ? performance.now() : null;
let revealFrom = 0;
let spotlightStart = null;
let spotlightFrom = 0;
let releasingSpotlight = false;
let scrollStart = null;
let scrollFromIndex = activeIndex;
let describedOutline = {};
let describedLog;

function logDetails() {
  return {
    entry: entry.value.trim(), location: locationField.value.trim(), researcher: researcher.value.trim(),
    recordIndicator: tally.checked
  };
}

function ease(progress) {
  return progress * progress * (3 - 2 * progress);
}

function phaseLengths(settings, kind, from, stayExpanded, reduced = reducedMotion.matches) {
  const rise = reduced || from >= 1 ? 0 : settings[kind + 'FadeIn'];
  return stayExpanded ? [rise] : [rise, settings[kind + 'Hold'], reduced ? 0 : settings[kind + 'FadeOut']];
}

function revealPhase(time, start, from, lengths) {
  if (start === null) return { value: 0 };
  const elapsed = Math.max(0, time - start);
  const [rise, hold, fade] = lengths;
  if (elapsed < rise) {
    return { value: from + (1 - from) * ease(elapsed / rise), animating: true };
  }
  if (lengths.length === 1) return { value: 1 };
  const fadeAt = rise + hold;
  if (elapsed < fadeAt) return { value: 1, nextChange: fadeAt - elapsed };
  if (elapsed < fadeAt + fade) {
    return { value: 1 - ease((elapsed - fadeAt) / fade), animating: true };
  }
  return { value: 0 };
}

function outlinePhase(time) {
  if (!topics.length) return { value: 0 };
  if (mode === 'full' && revealStart === null) return { value: 1 };
  return revealPhase(time, revealStart, revealFrom, phaseLengths(timing, 'outline', revealFrom, mode === 'full'));
}

function spotlightPhase(time) {
  if (!selectedText()) return { value: 0 };
  if (releasingSpotlight) {
    const progress = timing.spotlightFadeOut ? Math.max(0, time - spotlightStart) / timing.spotlightFadeOut : 1;
    return progress >= 1 || reducedMotion.matches ? { value: 0 } :
      { value: spotlightFrom * (1 - ease(progress)), animating: true };
  }
  if (spotlightHeld && spotlightStart === null) return { value: 1 };
  return revealPhase(time, spotlightStart, spotlightFrom, phaseLengths(timing, 'spotlight', spotlightFrom, spotlightHeld));
}

function selectedText() {
  return titleSelected ? logTitle : topics[activeIndex] || '';
}

const prompter = setupPrompter();
function setupPrompter() {
  const toggle = byId('toggle-prompter');
  if (!toggle) return null;
  const panel = byId('prompter-panel');
  const reader = byId('floating-prompter');
  const playbackSlot = byId('reader-actions-slot');
  const viewport = byId('prompter-viewport');
  const text = byId('prompter-text');
  const script = byId('prompter-script');
  const speed = byId('prompter-speed');
  const speedValue = byId('prompter-speed-value');
  const speedUnit = byId('prompter-speed-unit');
  const hold = byId('prompter-hold');
  const karaoke = byId('prompter-karaoke');
  const play = byId('prompter-play');
  const playbackActions = play.parentElement;
  const outlineOptions = nextTopic.parentElement;
  const nextLabel = nextTopic.querySelector('.control-label');
  const playLabel = byId('prompter-play-label');
  const restart = byId('prompter-restart');
  const autoWidth = byId('prompter-auto-width');
  const layoutInputs = {
    width: byId('prompter-width'), height: byId('prompter-height'),
    offsetX: byId('prompter-offset-x'), offsetY: byId('prompter-offset-y'), fontScale: byId('prompter-font-scale')
  };
  const saved = readSaved(prompterKey);
  script.value = typeof saved?.script === 'string' ? saved.script : '';
  hold.checked = saved?.hold === true;
  karaoke.checked = saved?.karaoke === true;
  function savedRate(value, min, max, fallback) {
    return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
  }
  let rate = savedRate(saved?.speed, 1, 200, 35);
  let wordsPerMinute = savedRate(saved?.wordsPerMinute, 30, 400, 150);
  const wordReader = createKaraokeReader(viewport, text);
  const heldInputs = new Set();
  let frame = null;
  let lastTime = 0;
  let position = 0;
  let lastWritten = 0;
  let limit = 0;
  let showingScript = false;
  let lastSource;
  let cues = [];
  let nextCue = 0;
  let hasContent = false;

  function layoutValues() {
    return Object.fromEntries(Object.entries(layoutInputs).map(([key, input]) => [key, input.valueAsNumber]));
  }
  function showLayout() {
    const { width, height, offsetX, offsetY, fontScale } = layoutValues();
    if (autoWidth.checked) reader.style.removeProperty('--reader-width');
    else reader.style.setProperty('--reader-width', width + '%');
    reader.style.setProperty('--reader-height', height / 100);
    reader.style.setProperty('--reader-x', offsetX / 100);
    reader.style.setProperty('--reader-y', offsetY / 100);
    reader.style.setProperty('--reader-font', fontScale / 100);
    const labels = {
      width: autoWidth.checked ? 'Auto' : width + '%', height: height + '%', fontScale: fontScale + '%',
      offsetX: offsetX === 0 ? 'Centre' : Math.abs(offsetX) + '% ' + (offsetX < 0 ? 'left' : 'right'),
      offsetY: offsetY === 0 ? 'Top' : offsetY + '% down'
    };
    for (const [key, input] of Object.entries(layoutInputs)) {
      byId(input.id + '-value').textContent = labels[key];
      input.setAttribute('aria-valuetext', labels[key]);
    }
    if (!reader.hidden) { measure(); writePosition(); }
  }
  function restoreLayout(settings) {
    autoWidth.checked = settings?.autoWidth !== false;
    for (const [key, { min, max, initial }] of Object.entries(prompterLayout)) {
      layoutInputs[key].value = savedRate(settings?.[key], min, max, initial);
    }
    showLayout();
  }
  function preferences() {
    return { script: script.value, speed: rate, wordsPerMinute, hold: hold.checked, karaoke: karaoke.checked,
      autoWidth: autoWidth.checked, ...layoutValues() };
  }
  function save() {
    try { localStorage.setItem(prompterKey, JSON.stringify(preferences())); }
    catch { /* The reader still works for this session. */ }
  }
  function showSpeed(syncExact = true) {
    speed.min = speedValue.min = karaoke.checked ? '30' : '1';
    speed.max = speedValue.max = karaoke.checked ? '400' : '200';
    speed.value = String(karaoke.checked ? wordsPerMinute : rate);
    if (syncExact) speedValue.value = speed.value;
    speedUnit.textContent = karaoke.checked ? 'wpm' : 'px/s';
    speed.setAttribute('aria-valuetext', speed.value + (karaoke.checked ? ' words per minute' : ' pixels per second'));
  }
  function usesHoldToScroll() {
    return recordingViewActive() || hold.checked;
  }
  function showPlaybackState() {
    const label = usesHoldToScroll() ? 'Hold to scroll' : frame !== null ? 'Pause scrolling' :
      position > 0 && position < limit ? 'Resume scrolling' : 'Start scrolling';
    if (playLabel.textContent !== label) playLabel.textContent = label;
    play.setAttribute('aria-pressed', String(frame !== null));
  }
  function pause() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    heldInputs.clear();
    showPlaybackState();
  }
  function measure() {
    if (reader.hidden) return;
    if (karaoke.checked && hasContent) {
      wordReader.measure();
      limit = wordReader.limit;
    } else limit = hasContent ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) : 0;
    position = Math.min(position, limit);
    play.disabled = restart.disabled = limit === 0;
    if (!limit) pause();
  }
  function writePosition(follow = true) {
    if (karaoke.checked && hasContent) wordReader.render(position, follow);
    else if (follow) viewport.scrollTop = position;
    lastWritten = viewport.scrollTop;
  }
  function readManualPosition() {
    if (viewport.scrollTop === lastWritten) return;
    const previous = position;
    position = karaoke.checked && hasContent ? wordReader.positionForScroll(position) :
      Math.max(0, Math.min(limit, viewport.scrollTop));
    if (karaoke.checked && position !== previous) {
      // Seeking skips actions; playback can trigger the cue exactly at the landing word.
      const upcoming = cues.findIndex(cue => cue.position >= position);
      nextCue = upcoming < 0 ? cues.length : upcoming;
    }
    writePosition(false);
  }
  function rewind() {
    position = 0;
    nextCue = 0;
    writePosition();
    lastTime = performance.now();
    showPlaybackState();
  }
  function applyReachedCues() {
    if (!karaoke.checked) return;
    let target;
    while (nextCue < cues.length && cues[nextCue].position <= position) {
      const cue = cues[nextCue++];
      if (cue.title ? Boolean(logTitle) : cue.topicIndex < topics.length) target = cue;
    }
    if (!target) return;
    if (target.title) {
      if (!titleSelected) selectTitle();
    } else if (titleSelected || activeIndex !== target.topicIndex) {
      selectTopic(target.topicIndex);
    }
  }
  function advance(now) {
    if (reader.hidden || document.hidden) { pause(); return; }
    // Browsers can round scrollTop. Keep the unrounded distance while accepting manual scrolling.
    readManualPosition();
    const unitsPerSecond = karaoke.checked ? wordsPerMinute / 60 : rate;
    position = Math.min(limit, position + unitsPerSecond * Math.max(0, now - lastTime) / 1000);
    lastTime = now;
    writePosition();
    applyReachedCues();
    if (position >= limit) pause();
    else frame = requestAnimationFrame(advance);
  }
  function updateText(force = false) {
    if (reader.hidden) return;
    const hasScript = Boolean(script.value.trim());
    const source = hasScript ? script.value : selectedText();
    if (source !== lastSource || hasScript !== showingScript || force) {
      const parsed = hasScript ? parsePrompterScript(source) : { text: source, cues: [] };
      cues = parsed.cues;
      nextCue = 0;
      hasContent = Boolean(parsed.text.trim());
      if (karaoke.checked && hasContent) wordReader.setText(parsed.text);
      else text.textContent = hasContent ? parsed.text : hasScript ? 'Add words to your script.' : 'Add a script in Teleprompter.';
      lastSource = source;
      measure();
      if (force || karaoke.checked || !hasScript || !showingScript) { pause(); rewind(); }
    }
    showingScript = hasScript;
  }
  function placeNextTopic() {
    const besideReader = recordingViewActive() && !reader.hidden;
    const destination = besideReader ? playbackActions : outlineOptions;
    if (nextTopic.parentElement === destination) return;
    destination.append(nextTopic);
    nextLabel.textContent = besideReader ? 'Next outline item' : 'Next topic';
    nextTopic.title = nextLabel.textContent + ' (N)';
  }
  function setOpen(open) {
    const opening = open && panel.hidden;
    if (!open) {
      pause();
      if (panel.contains(document.activeElement) || reader.contains(document.activeElement) || playbackSlot?.contains(document.activeElement)) {
        focusToolbarControl(toggle);
      }
    }
    panel.hidden = reader.hidden = !open;
    if (playbackSlot) playbackSlot.hidden = !open;
    placeNextTopic();
    toggle.setAttribute('aria-expanded', String(open));
    if (open) { updateText(); measure(); }
    const rail = panel.parentElement;
    if (opening && getComputedStyle(rail).overflowY === 'auto') {
      const panelBounds = panel.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      rail.scrollTop += Math.max(0, Math.min(panelBounds.top - railBounds.top - 4, panelBounds.bottom - railBounds.bottom + 4));
    }
  }
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  script.addEventListener('input', () => { save(); updateText(); });
  for (const input of [autoWidth, ...Object.values(layoutInputs)]) {
    input.addEventListener('input', () => {
      if (input === layoutInputs.width) autoWidth.checked = false;
      showLayout();
      save();
    });
  }
  function updateSpeed(value, syncExact = true) {
    if (karaoke.checked) wordsPerMinute = value;
    else rate = value;
    showSpeed(syncExact);
    save();
  }
  for (const event of ['input', 'change']) speed.addEventListener(event, () => updateSpeed(speed.valueAsNumber));
  speedValue.addEventListener('input', () => {
    if (Number.isInteger(speedValue.valueAsNumber) && speedValue.validity.valid) updateSpeed(speedValue.valueAsNumber, false);
  });
  function commitExactSpeed() {
    const value = speedValue.valueAsNumber;
    if (Number.isFinite(value)) updateSpeed(Math.max(Number(speed.min), Math.min(Number(speed.max), Math.round(value))));
    else showSpeed();
  }
  speedValue.addEventListener('change', commitExactSpeed);
  speedValue.addEventListener('blur', commitExactSpeed);
  hold.addEventListener('change', () => { pause(); save(); });
  karaoke.addEventListener('change', () => { showSpeed(); updateText(true); save(); });
  function start() {
    if (frame !== null) return;
    measure();
    if (reader.hidden || !limit || document.hidden) return;
    readManualPosition();
    if (position >= limit) rewind();
    lastTime = performance.now();
    applyReachedCues();
    frame = requestAnimationFrame(advance);
    showPlaybackState();
  }
  function press(source) {
    if (play.disabled || reader.hidden) return;
    heldInputs.add(source);
    start();
  }
  function release(source) {
    if (heldInputs.delete(source) && !heldInputs.size) pause();
  }
  function scrollShortcut() {
    if (usesHoldToScroll()) press('w');
    else play.click();
  }
  play.addEventListener('click', () => {
    if (usesHoldToScroll()) return;
    if (frame === null) start();
    else pause();
  });
  play.addEventListener('pointerdown', event => {
    if (!usesHoldToScroll() || event.button !== 0) return;
    if (event.isTrusted) play.setPointerCapture(event.pointerId);
    press(event.pointerId);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    window.addEventListener(event, ({ pointerId }) => release(pointerId), true);
  }
  play.addEventListener('keydown', event => {
    if (!usesHoldToScroll() || !['Enter', ' '].includes(event.key) ||
        event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) press(event.key.toLowerCase());
  });
  window.addEventListener('keyup', event => release(event.key.toLowerCase()), true);
  play.addEventListener('blur', () => { release('enter'); release(' '); });
  window.addEventListener('blur', () => { if (usesHoldToScroll()) pause(); });
  byId('enable-shortcuts').addEventListener('change', event => { if (!event.target.checked) release('w'); });
  document.addEventListener('focusin', ({ target }) => {
    if (target.isContentEditable || target.closest('textarea, select, input:not([type=range]):not([type=checkbox]):not([type=radio])')) release('w');
  });
  restart.addEventListener('click', rewind);
  viewport.addEventListener('scroll', () => {
    if (frame === null && !reader.hidden) { readManualPosition(); showPlaybackState(); }
  }, { passive: true });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(text);
  }
  window.addEventListener('resize', measure);
  document.addEventListener('fullscreenchange', measure);
  document.fonts?.addEventListener('loadingdone', measure);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('pagehide', pause);
  restoreLayout(saved);
  showSpeed();
  showPlaybackState();
  function restore(settings) {
    pause();
    if (typeof settings.script === 'string') script.value = settings.script;
    rate = settings.speed;
    wordsPerMinute = settings.wordsPerMinute;
    hold.checked = settings.hold;
    karaoke.checked = settings.karaoke;
    lastSource = undefined;
    position = lastWritten = viewport.scrollTop = 0;
    restoreLayout(settings);
    showSpeed();
    updateText(true);
    showPlaybackState();
  }
  return { updateText, setOpen, scrollShortcut, preferences, restore, pause, placeNextTopic };
}

function scrollProgressAt(time) {
  if (scrollStart === null || reducedMotion.matches || !timing.topicScroll) return 1;
  return ease(Math.max(0, Math.min(1, (time - scrollStart) / timing.topicScroll)));
}

// Preserve the fraction of the current phase when a duration changes. Finished cues stay finished.
function retimedStart(start, time, oldLengths, newLengths) {
  if (start === null) return null;
  let remaining = Math.max(0, time - start);
  let newElapsed = 0;
  for (let i = 0; i < oldLengths.length; i++) {
    if (remaining < oldLengths[i]) return time - newElapsed - newLengths[i] * (remaining / oldLengths[i]);
    remaining -= oldLengths[i];
    newElapsed += newLengths[i];
  }
  return null;
}

function retimeAnimations(previous, next, oldReduced = reducedMotion.matches, newReduced = reducedMotion.matches) {
  const time = performance.now();
  revealStart = retimedStart(revealStart, time,
    phaseLengths(previous, 'outline', revealFrom, mode === 'full', oldReduced),
    phaseLengths(next, 'outline', revealFrom, mode === 'full', newReduced));
  const spotLengths = (settings, reduced) => releasingSpotlight ? [reduced ? 0 : settings.spotlightFadeOut] :
    phaseLengths(settings, 'spotlight', spotlightFrom, spotlightHeld, reduced);
  const newSpotStart = retimedStart(spotlightStart, time, spotLengths(previous, oldReduced), spotLengths(next, newReduced));
  if (newSpotStart === null) clearSpotlight();
  else spotlightStart = newSpotStart;
  scrollStart = retimedStart(scrollStart, time,
    [oldReduced ? 0 : previous.topicScroll], [newReduced ? 0 : next.topicScroll]);
}

function clearSpotlight() {
  if (spotlightStart === null) return;
  spotlightStart = null;
  releasingSpotlight = false;
  spotlightStatus.textContent = '';
}

function announceSpotlight() {
  spotlightStatus.textContent = 'Spotlighting ' + selectedText() + ' with a ' + (timing.spotlightHold / 1000) + '-second hold.';
}

function applyTiming(changes) {
  if (Object.entries(changes).every(([key, value]) => timing[key] === value)) return;
  const next = { ...timing, ...changes };
  const holdChanged = next.spotlightHold !== timing.spotlightHold;
  retimeAnimations(timing, next);
  Object.assign(timing, next);
  try { localStorage.setItem(timingKey, JSON.stringify(timing)); } catch { /* The live timing still applies. */ }
  if (holdChanged && spotlightStart !== null && !spotlightHeld && !releasingSpotlight) announceSpotlight();
  draw();
}

const timingForm = byId('timing-form');
if (timingForm) {
  timingForm.addEventListener('submit', event => event.preventDefault());
  const fields = new Map();
  for (const key of Object.keys(timingDefaults)) {
    const field = byId('timing-' + key);
    if (!field) continue;
    fields.set(key, field);
    field.value = String(timing[key] / 1000);
    field.addEventListener('input', () => {
      const ms = Math.round(field.valueAsNumber * 1000);
      if (field.validity.valid && validTiming(ms)) applyTiming({ [key]: ms });
    });
    const commit = () => {
      const value = field.valueAsNumber;
      if (Number.isFinite(value)) {
        const ms = Math.max(0, Math.round(value * 100) * 10);
        if (validTiming(ms)) applyTiming({ [key]: ms });
      }
      field.value = String(timing[key] / 1000);
    };
    field.addEventListener('change', commit);
    field.addEventListener('blur', commit);
  }
  byId('reset-timing')?.addEventListener('click', () => {
    applyTiming(timingDefaults);
    for (const [key, field] of fields) field.value = String(timing[key] / 1000);
  });
}

function describeFrame(details, frame, expansion, spotlighted) {
  const peersVisible = topics.length > (titleSelected ? 0 : 1) && expansion > 0;
  const inline = Boolean(selectedText()) && (titleSelected || expansion === 0) && !spotlighted;
  const log = [
    'Log entry ' + (details.entry || 'unspecified'), 'Location ' + (details.location || 'unspecified'),
    'Researcher ' + (details.researcher || 'unspecified'), 'Local time ' + frame.timeText, 'Date ' + frame.dateText,
    cameraState === 'recording' ? (details.recordIndicator ? 'Recording. Elapsed ' + frame.elapsedText : 'Finishing the recording') :
      cameraState === 'ready' ? 'Camera preview' :
      details.recordIndicator ? 'REC indicator preview at upper right. Elapsed ' + frame.elapsedText : '',
    cameraState === 'ready' || cameraState === 'recording'
      ? 'Camera picture ' + (cameraPicture === 'freeze' ? 'frozen' : cameraPicture) + '. Microphone ' + (capture.muted ? 'muted' : 'on') : ''
  ].filter(Boolean).join('. ');
  if (describedOutline.topics !== topics || describedOutline.activeIndex !== activeIndex ||
      describedOutline.logTitle !== logTitle || describedOutline.titleSelected !== titleSelected ||
      describedOutline.peersVisible !== peersVisible || describedOutline.spotlighted !== spotlighted ||
      describedOutline.inline !== inline) {
    let text = titleSelected ? 'Selected title ' + logTitle : (topics.length ? 'Current topic ' + topics[activeIndex] : '');
    if (peersVisible) {
      const headings = topics.map((topic, index) => `${index + 1}. ${!titleSelected && index === activeIndex ? 'Current topic ' : ''}${topic}`);
      text = (titleSelected ? text + '. ' : '') + 'Outline. ' + headings.join('. ');
    }
    const subject = titleSelected ? 'title' : 'heading';
    if (spotlighted) text += '. The current ' + subject + ' is spotlighted at middle left.';
    if (inline) text += '. The ' + subject + ' is inline with the log details.';
    describedOutline = { topics, activeIndex, logTitle, titleSelected, peersVisible, spotlighted, inline, text };
  } else if (describedLog === log) {
    return;
  }
  describedLog = log;
  description.textContent = [log, describedOutline.text].filter(Boolean).join('. ');
}

function draw(now = new Date()) {
  clearTimeout(tick);
  cancelAnimationFrame(animationFrame);
  const year = String(now.getFullYear());
  if (copyrightYear && copyrightYear.textContent !== year) copyrightYear.textContent = year;
  const details = logDetails();
  const time = performance.now();
  const live = cameraState === 'ready' || cameraState === 'recording';
  if (live) details.recordIndicator = cameraState === 'recording' && Boolean(cameraSource.srcObject);
  let backdrop = image;
  if (live) {
    backdrop = cameraPicture === 'live' && hasCameraFrame() ? cameraSource : frozenPicture;
  }
  const outline = outlinePhase(time);
  const spotlight = spotlightPhase(time);
  const scrollProgress = scrollProgressAt(time);
  if (scrollProgress === 1) scrollStart = null;
  if (!spotlight.value && !spotlight.animating) clearSpotlight();
  const frame = renderFrame(context, {
    ...details, now, image: backdrop, backgroundColor: live && cameraPicture === 'blank' ? '#000' : undefined, topics, activeIndex,
    selectedTitle: titleSelected ? logTitle : '',
    elapsedMs: recordingStartedAt === null ? 0 : time - recordingStartedAt,
    contextOpacity: topics.length > (titleSelected ? 0 : 1) ? outline.value * peerOpacity : 0,
    outlineExpansion: outline.value,
    scrollFromIndex: scrollStart === null ? activeIndex : scrollFromIndex,
    scrollProgress,
    spotlightProgress: spotlight.value
  });
  describeFrame(details, frame, outline.value, spotlight.value > 0);
  if (document.hidden || byId('recorder')?.hidden) return;
  if (live) {
    tick = setTimeout(draw, Math.max(0, 1000 / 30 - (performance.now() - time)));
  } else if (outline.animating || spotlight.animating || scrollProgress < 1) {
    animationFrame = requestAnimationFrame(() => draw());
  } else {
    const nextSecond = 1000 - Date.now() % 1000;
    tick = setTimeout(draw, Math.min(nextSecond, outline.nextChange ?? Infinity, spotlight.nextChange ?? Infinity));
  }
}

function storeOutline() {
  try {
    localStorage.setItem(outlineKey, JSON.stringify({ topics, activeIndex, mode, title: logTitle, titleSelected, spotlightHeld }));
  } catch {
    byId('outline-status').textContent = 'This browser could not save the outline for next time.';
  }
}

function updateSelection() {
  prompter?.updateText();
  titleButton.hidden = !logTitle;
  titleButton.setAttribute('aria-pressed', String(titleSelected));
  byId('title-value').textContent = logTitle;
  Array.from(outlineList.children).forEach((item, index) => {
    const button = item.firstElementChild;
    if (!titleSelected && index === activeIndex) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  nextTopic.disabled = !topics.length || (!titleSelected && activeIndex >= topics.length - 1);
  spotlightButton.disabled = !selectedText() || spotlightHeld;
  holdSpotlightButton.disabled = !selectedText() && !spotlightHeld;
  holdSpotlightButton.setAttribute('aria-pressed', String(spotlightHeld));
  byId('outline-position').textContent = titleSelected ? 'Title selected' :
    topics.length ? `Topic ${activeIndex + 1} of ${topics.length}` : '';
}

const cueTarget = byId('prompter-cue-target');
const insertCue = byId('insert-prompter-cue');
function refreshCueTargets() {
  const previous = cueTarget.value;
  const choices = topics.map((topic, index) => new Option(`${index + 1}. ${topic}`, `[[topic:${index + 1}]]`));
  if (logTitle) choices.unshift(new Option('Title · ' + logTitle, '[[title]]'));
  cueTarget.disabled = insertCue.disabled = choices.length === 0;
  if (!choices.length) choices.push(new Option('Add an outline item first', ''));
  const options = document.createDocumentFragment();
  for (const option of choices) options.append(option);
  cueTarget.replaceChildren(options);
  if (choices.some(option => option.value === previous)) cueTarget.value = previous;
  else if (!cueTarget.disabled) cueTarget.value = titleSelected ? '[[title]]' : `[[topic:${activeIndex + 1}]]`;
}
insertCue.addEventListener('click', () => {
  if (!cueTarget.value) return;
  const script = byId('prompter-script');
  const cursor = script.selectionStart;
  script.focus({ preventScroll: true });
  // A selection marks the start of a passage. Keep the selected words in the script.
  script.setRangeText(cueTarget.value, cursor, cursor, 'end');
  script.dispatchEvent(new Event('input', { bubbles: true }));
});

function buildTopicList() {
  const items = document.createDocumentFragment();
  topics.forEach((topic, index) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.index = String(index);
    const number = String(index + 1);
    button.dataset.keyhint = number;
    if (number.length === 1) button.setAttribute('aria-keyshortcuts', number);
    button.title = 'Select topic ' + number + ' by typing its number';
    button.textContent = topic;
    item.append(button);
    items.append(item);
  });
  outlineList.replaceChildren(items);
  refreshCueTargets();
  updateSelection();
}

function showSelectedTopicInList() {
  if (titleSelected || !topics.length || outlineRead.hidden || outlinePanel.hidden) return;
  const bounds = outlineList.children[activeIndex].getBoundingClientRect();
  const top = outlineList.getBoundingClientRect().top + outlineList.clientTop;
  const bottom = top + outlineList.clientHeight;
  if (bounds.top < top || bounds.height > outlineList.clientHeight) outlineList.scrollTop += bounds.top - top;
  else if (bounds.bottom > bottom) outlineList.scrollTop += bounds.bottom - bottom;
}

function selectTopic(index, reveal = titleSelected || index !== activeIndex) {
  if (index < 0 || index >= topics.length) return;
  const time = performance.now();
  if (titleSelected || index !== activeIndex) {
    clearSpotlight();
    const progress = scrollProgressAt(time);
    // Start a rapid retarget at the current fractional row, including wrapped headings.
    scrollFromIndex = progress === 1 ? activeIndex : scrollFromIndex + (activeIndex - scrollFromIndex) * progress;
    scrollStart = reducedMotion.matches || scrollFromIndex === index ? null : time;
  }
  if (reveal && mode === 'focus') {
    revealFrom = outlinePhase(time).value;
    revealStart = topics.length > 1 ? time : null;
  }
  titleSelected = false;
  activeIndex = index;
  const disablingFocusedNext = document.activeElement === nextTopic && index === topics.length - 1;
  updateSelection();
  showSelectedTopicInList();
  draw();
  byId('outline-status').textContent = `Current topic ${activeIndex + 1} of ${topics.length}. ${topics[activeIndex]}`;
  storeOutline();
  if (disablingFocusedNext) focusToolbarControl(outlineButton);
}

function setOutlineEditing(editing, focus = true) {
  outlineRead.hidden = editing;
  outlineEdit.hidden = !editing;
  if (editing) {
    titleInput.value = logTitle;
    outlineText.value = topics.join('\n');
    if (focus && !outlinePanel.hidden) outlineText.focus();
  } else showSelectedTopicInList();
}

let outlineVisibilityChosen = false;
const readerSettingsButton = byId('open-reader-settings');
const readerSettingsPanel = byId('reader-settings-panel');
const readerAppearance = byId('prompter-appearance');
const appearanceOrigin = document.createComment('Teleprompter layout in Settings');
readerAppearance.before(appearanceOrigin);
let appearanceWasOpen = false;
let temporaryReader = false;

function setReaderSettingsOpen(open, returnFocus = false) {
  if (open === !readerSettingsPanel.hidden) return;
  readerSettingsPanel.hidden = !open;
  readerSettingsButton.setAttribute('aria-expanded', String(open));
  if (open) {
    setOutlineOpen(false);
    appearanceWasOpen = readerAppearance.open;
    byId('reader-settings-slot').append(readerAppearance);
    readerAppearance.open = true;
    temporaryReader = byId('floating-prompter').hidden;
    if (temporaryReader) prompter.setOpen(true);
    byId('reader-settings-heading').focus({ preventScroll: true });
  } else {
    appearanceOrigin.after(readerAppearance);
    readerAppearance.open = appearanceWasOpen;
    if (temporaryReader) prompter.setOpen(false);
    temporaryReader = false;
    if (returnFocus) focusToolbarControl(readerSettingsButton);
  }
}
readerSettingsButton.addEventListener('click', () => setReaderSettingsOpen(readerSettingsPanel.hidden, true));
byId('close-reader-settings').addEventListener('click', () => setReaderSettingsOpen(false, true));
byId('toggle-prompter').addEventListener('click', () => { temporaryReader = false; });
byId('open-welcome')?.addEventListener('click', () => setReaderSettingsOpen(false));
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || readerSettingsPanel.hidden ||
      !(readerSettingsPanel.contains(event.target) || event.target === readerSettingsButton)) return;
  event.preventDefault();
  setReaderSettingsOpen(false, true);
});

function setOutlineOpen(open, userChoice = true) {
  if (userChoice) outlineVisibilityChosen = true;
  if (open) {
    const needsFocus = readerSettingsPanel.contains(document.activeElement) || document.activeElement === readerSettingsButton;
    setReaderSettingsOpen(false);
    if (needsFocus) focusToolbarControl(outlineButton);
  }
  readerSettingsButton.hidden = open;
  if (!open && outlinePanel.contains(document.activeElement)) focusToolbarControl(outlineButton);
  outlinePanel.hidden = !open;
  outlineButton.setAttribute('aria-expanded', String(open));
  if (open) showSelectedTopicInList();
}

outlineButton.addEventListener('click', () => setOutlineOpen(outlinePanel.hidden));
for (const radio of [focusMode, fullMode]) {
  radio.addEventListener('change', () => {
    if (!radio.checked || radio.value === mode) return;
    const time = performance.now();
    revealFrom = outlinePhase(time).value;
    revealStart = topics.length ? time : null;
    mode = radio.value;
    draw();
    storeOutline();
  });
}
spotlightButton.addEventListener('click', () => {
  const time = performance.now();
  spotlightFrom = spotlightPhase(time).value;
  releasingSpotlight = false;
  spotlightStart = time;
  announceSpotlight();
  draw();
});

holdSpotlightButton.addEventListener('click', () => {
  const time = performance.now();
  spotlightFrom = spotlightPhase(time).value;
  spotlightStart = time;
  spotlightHeld = !spotlightHeld;
  releasingSpotlight = !spotlightHeld;
  updateSelection();
  storeOutline();
  draw();
});

function selectTitle() {
  if (!logTitle) return;
  if (!titleSelected) clearSpotlight();
  titleSelected = true;
  scrollStart = null;
  updateSelection();
  draw();
  storeOutline();
  byId('outline-status').textContent = 'Selected title. ' + logTitle;
}
titleButton.addEventListener('click', selectTitle);

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || outlinePanel.hidden ||
      !(outlinePanel.contains(event.target) || event.target === outlineButton)) return;
  event.preventDefault();
  setOutlineOpen(false);
  focusToolbarControl(outlineButton);
});
outlineList.addEventListener('click', event => {
  const button = event.target.closest('button[data-index]');
  if (button) selectTopic(Number(button.dataset.index));
});
nextTopic.addEventListener('click', () => selectTopic(titleSelected ? 0 : activeIndex + 1));
editOutline.addEventListener('click', () => setOutlineEditing(true));
byId('cancel-outline').addEventListener('click', () => {
  if (topics.length || logTitle) {
    setOutlineEditing(false);
    editOutline.focus();
  } else {
    titleInput.value = '';
    outlineText.value = '';
    setOutlineOpen(false);
    focusToolbarControl(outlineButton);
  }
});
function outlineWithDraft() {
  const edited = outlineText.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  // Track the occurrence as well as the text so repeated topics can be selected independently.
  const previous = topics[activeIndex];
  const occurrence = topics.slice(0, activeIndex).filter(topic => topic === previous).length;
  const matches = edited.flatMap((topic, index) => topic === previous ? [index] : []);
  const index = matches.length ? matches[Math.min(occurrence, matches.length - 1)]
    : Math.max(0, Math.min(activeIndex, edited.length - 1));
  const title = titleInput.value.trim();
  return { topics: edited, activeIndex: index, title, titleSelected: Boolean(title && (titleSelected || !edited.length)), mode, spotlightHeld };
}
function preventModifiedSubmit(event) {
  // Modified Enter can implicitly submit a single-line field or activate a focused button.
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey &&
      !event.isComposing && event.target !== outlineText) event.preventDefault();
}
outlineEdit.addEventListener('keydown', preventModifiedSubmit);
outlineEdit.addEventListener('submit', event => {
  event.preventDefault();
  ({ topics, activeIndex, title: logTitle, titleSelected } = outlineWithDraft());
  scrollStart = null;
  clearSpotlight();
  buildTopicList();
  setOutlineEditing(!topics.length && !logTitle);
  if (titleSelected) {
    selectTitle();
    titleButton.focus();
  } else if (topics.length) {
    selectTopic(activeIndex, true);
    outlineList.children[activeIndex].firstElementChild.focus();
  } else {
    revealStart = null;
    draw();
    byId('outline-status').textContent = 'Outline cleared.';
    storeOutline();
  }
});
buildTopicList();
setOutlineEditing(!topics.length && !logTitle);
if (wideWorkspace.matches) setOutlineOpen(true, false);
wideWorkspace.addEventListener('change', ({ matches }) => {
  if (matches && !recordingViewActive() && !outlineVisibilityChosen) setOutlineOpen(true, false);
});

function setEditor(open) {
  editor.hidden = !open;
  editButton.setAttribute('aria-expanded', String(open));
  if (open) {
    entry.focus();
    entry.select();
  } else {
    editButton.focus();
  }
}

editButton.addEventListener('click', () => setEditor(editor.hidden));
function storeLogDetails() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(logDetails()));
  } catch { /* Editing the frame does not require persistent storage. */ }
}
function updatePreview() {
  draw();
  storeLogDetails();
}
editor.addEventListener('input', updatePreview);
tally.addEventListener('change', updatePreview);
editor.addEventListener('submit', event => {
  event.preventDefault();
  setEditor(false);
});
editor.addEventListener('keydown', preventModifiedSubmit);

byId('add-still').addEventListener('click', () => fileInput.click());
function rememberReference() {
  try {
    if (builtinReference) localStorage.setItem(referenceKey, JSON.stringify(builtinReference));
    else localStorage.removeItem(referenceKey);
  } catch { /* The selected image still applies now. */ }
}
function setBuiltinReference(reference) {
  const request = ++imageRequest;
  builtinReference = reference;
  image = null;
  byId('still-action').textContent = reference ? 'Replace image' : 'Add reference image';
  byId('remove-still').hidden = !reference;
  if (!reference) return;
  const next = new Image();
  next.src = new URL('./harbour.webp', import.meta.url);
  next.decode().then(() => {
    if (request !== imageRequest) return;
    image = next;
    draw();
  }).catch(() => {
    if (request === imageRequest) status.textContent = 'The harbour reference image could not be opened.';
  });
}
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  const request = ++imageRequest;
  const url = URL.createObjectURL(file);
  try {
    const next = new Image();
    next.src = url;
    await next.decode();
    if (request !== imageRequest) return;
    image = next;
    builtinReference = null;
    rememberReference();
    byId('still-action').textContent = 'Replace image';
    byId('remove-still').hidden = false;
    status.textContent = '';
    draw();
  } catch {
    if (request === imageRequest) status.textContent = 'That image could not be opened. Try a JPEG, PNG or WebP file.';
  } finally {
    URL.revokeObjectURL(url);
  }
});
byId('remove-still').addEventListener('click', () => {
  setBuiltinReference(null);
  rememberReference();
  byId('add-still').focus();
  status.textContent = '';
  draw();
});

byId('export-frame').addEventListener('click', () => {
  const now = new Date();
  draw(now);
  try {
    canvas.toBlob(blob => {
      if (!blob) {
        status.textContent = 'The frame could not be saved. Try again.';
        return;
      }
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = 'video-log-' + now.toISOString().replace(/[:.]/g, '-') + '.png';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      status.textContent = 'Frame exported as a 1920 × 1080 PNG.';
    }, 'image/png');
  } catch {
    status.textContent = 'The frame could not be saved. Try a different reference image.';
  }
});

function warnDuringRecording(event) {
  event.preventDefault();
  event.returnValue = true;
}

function hasCameraFrame() {
  return cameraSource.readyState >= 2 && cameraSource.videoWidth > 0 && cameraSource.videoHeight > 0;
}

function labelAction(button, label, text) {
  if (label.textContent !== text) label.textContent = text;
  button.setAttribute('aria-label', text);
  button.title = text + ' (' + button.getAttribute('aria-keyshortcuts') + ')';
}

function syncSourceControls() {
  const active = cameraState === 'ready' || cameraState === 'recording';
  const needsCamera = recordingViewActive() && (cameraState === 'idle' || cameraState === 'error');
  recordButton.disabled = !active && !needsCamera;
  recordButton.classList.toggle('needs-camera', needsCamera);
  labelAction(recordButton, recordLabel, cameraState === 'recording' ? 'Stop recording' :
    cameraState === 'finishing' ? 'Finishing…' : needsCamera ? 'Enable camera & mic' : 'Start recording');
  const feedback = byId('recording-feedback');
  if (feedback) feedback.dataset.cameraState = cameraState;
  if (cameraSetupHint) {
    cameraSetupHint.hidden = recordingViewActive() || cameraState !== 'idle' || recordingUrl !== null;
    if (cameraSetupHint.hidden) recordButton.removeAttribute('aria-describedby');
    else recordButton.setAttribute('aria-describedby', cameraSetupHint.id);
  }
  const muted = active && capture.muted;
  if (muteButton) {
    muteButton.disabled = !active;
    muteButton.setAttribute('aria-pressed', String(muted));
    labelAction(muteButton, muteLabel, muted ? 'Unmute mic' : 'Mute mic');
  }
  for (const radio of pictureControls) {
    radio.checked = radio.value === cameraPicture;
    radio.disabled = !active || (radio.value === 'freeze' && !hasCameraFrame() && cameraPicture !== 'freeze');
  }
}

muteButton?.addEventListener('click', () => {
  if (cameraState !== 'ready' && cameraState !== 'recording') return;
  capture.setMuted(!capture.muted);
  syncSourceControls();
  recordStatus.textContent = (cameraState === 'recording' ? 'Recording. ' : '') + (capture.muted ? 'Microphone muted.' : 'Microphone on.');
  draw();
});

for (const radio of pictureControls) {
  radio.addEventListener('change', () => {
    if (!radio.checked || (cameraState !== 'ready' && cameraState !== 'recording')) return;
    if (radio.value === 'freeze') {
      try {
        if (!hasCameraFrame()) throw new Error();
        const snapshot = document.createElement('canvas');
        snapshot.width = cameraSource.videoWidth;
        snapshot.height = cameraSource.videoHeight;
        snapshot.getContext('2d').drawImage(cameraSource, 0, 0);
        frozenPicture = snapshot;
      } catch {
        syncSourceControls();
        recordStatus.textContent = 'A camera frame is not available to freeze yet.';
        return;
      }
    } else frozenPicture = null;
    cameraPicture = radio.value;
    syncSourceControls();
    draw();
  });
}
for (const event of ['loadeddata', 'resize', 'emptied']) cameraSource.addEventListener(event, syncSourceControls);
syncSourceControls();

function setCameraState(state, message) {
  cameraState = state;
  if (state !== 'recording') recordingStartedAt = null;
  const requesting = state === 'requesting';
  const live = state === 'ready' || state === 'recording';
  const finishing = state === 'finishing';
  restartApp.disabled = preparingRestart || state === 'recording' || finishing;
  if (!live) {
    cameraPicture = 'live';
    frozenPicture = null;
  }
  syncSourceControls();
  cameraButton.textContent = requesting ? 'Cancel' : live ? 'Turn off camera' : 'Enable camera & mic';
  cameraButton.disabled = finishing;
  recordButton.setAttribute('aria-pressed', String(state === 'recording'));
  tally.disabled = byId('add-still').disabled = byId('remove-still').disabled = requesting || live || finishing;
  if (state === 'recording' || finishing) window.addEventListener('beforeunload', warnDuringRecording);
  else window.removeEventListener('beforeunload', warnDuringRecording);
  if (welcome) {
    byId('load-settings').disabled = byId('open-welcome').disabled = state === 'recording' || finishing;
    if (resetSettings) resetSettings.disabled = undoResetSettings.disabled = state === 'recording' || finishing;
    if (loadDialog.open && (state === 'recording' || finishing)) {
      closeSettingsLoader();
      settingsNotice('Recording started. Open Load settings again after the take finishes.');
    }
  }
  recordStatus.textContent = message;
  draw();
}

function closeCamera(message, state = 'idle') {
  cameraGeneration++;
  capture.release();
  setCameraState(state, message);
}

async function openCamera() {
  const generation = ++cameraGeneration;
  playback.pause();
  setCameraState('requesting', 'Allow camera and microphone access to open the preview.');
  try {
    await capture.enable(cameraSource);
    if (generation !== cameraGeneration) return;
    if (document.hidden) {
      closeCamera('Camera and microphone off while the page is hidden.');
    } else {
      tally.checked = false;
      storeLogDetails();
      setCameraState('ready', 'Camera and microphone ready.');
    }
  } catch (error) {
    if (generation === cameraGeneration) closeCamera(error.message, 'error');
  }
}

function startRecording() {
  playback.pause();
  try {
    // Paint the tally before captureStream samples the first composited frame.
    cameraState = 'recording';
    draw();
    capture.start(canvas);
    recordingStartedAt = performance.now();
    if (mode === 'focus' && topics.length > 1) {
      const time = performance.now();
      revealFrom = outlinePhase(time).value;
      revealStart = time;
    }
    setCameraState('recording', capture.muted ? 'Recording with the microphone muted.' : 'Recording video and microphone audio.');
  } catch (error) {
    closeCamera(error.message, 'error');
  }
}

function showRecording({ blob, createdAt }) {
  const type = blob.type.split(';')[0].toLowerCase();
  const extension = {
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
    'video/ogg': 'ogv', 'video/x-matroska': 'mkv'
  }[type];
  const stamp = createdAt.replace(/[:.]/g, '-');
  const url = URL.createObjectURL(blob);
  playback.pause();
  playback.src = downloadLog.href = url;
  playback.hidden = downloadLog.hidden = false;
  downloadLog.download = 'video-log-' + stamp + (extension ? '.' + extension : '');
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = url;
}

async function finishRecording(reason = '') {
  if (cameraState !== 'recording') return;
  const generation = cameraGeneration;
  try {
    const result = capture.stop();
    setCameraState('finishing', 'Finishing the video…');
    const recording = await result;
    if (generation !== cameraGeneration) return;
    showRecording(recording);
    setCameraState('idle', (reason || 'Recording complete.') + ' Your video is ready to play or download.');
  } catch (error) {
    if (generation === cameraGeneration) closeCamera(error.message, 'error');
  }
}

cameraButton.addEventListener('click', () => {
  if (cameraState === 'recording') finishRecording('Camera and microphone off.');
  else if (cameraState === 'ready' || cameraState === 'requesting') closeCamera('Camera and microphone off.');
  else if (cameraState !== 'finishing') openCamera();
});
recordButton.addEventListener('click', () => {
  if (recordingViewActive() && (cameraState === 'idle' || cameraState === 'error')) openCamera();
  else if (cameraState === 'ready') startRecording();
  else if (cameraState === 'recording') finishRecording();
});
capture.addEventListener('interrupted', ({ detail }) => {
  cameraGeneration++;
  if (detail.recording) {
    showRecording(detail.recording);
    setCameraState('error', detail.message + ' Recovered video is ready to play or download.');
  } else {
    setCameraState('error', detail.message);
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && cameraState === 'recording') finishRecording('Recording stopped when the page was hidden.');
  else draw();
});
window.addEventListener('pagehide', () => {
  if (cameraState === 'recording') finishRecording('Recording stopped when you left the page.');
  else if (cameraState === 'ready' || cameraState === 'requesting') closeCamera('Camera and microphone off.');
});
reducedMotion.addEventListener('change', event => {
  retimeAnimations(timing, timing, !event.matches, event.matches);
  draw();
});

const fullscreenButton = byId('toggle-fullscreen');
const fullscreenLabel = byId('fullscreen-label');
const fullscreenStatus = byId('fullscreen-status');
const workspaceRoot = document.documentElement;
const relocatedControls = [
  [document.querySelector('.prompter-actions'), byId('reader-actions-slot')],
  [recordStatus, byId('recording-feedback')],
  [downloadLog, byId('recording-feedback')]
].filter(([node, slot]) => node && slot).map(([node, slot]) => {
  const origin = document.createComment('Recording view control');
  node.before(origin);
  return { node, slot, origin };
});
let priorOutline;
let viewRevision = 0;
let nativePending = false;
let requestedNativeExit = false;
let nativeActive = workspaceIsFullscreen();

function recordingViewActive() {
  return document.documentElement.hasAttribute('data-recording-view');
}

function workspaceIsFullscreen() {
  return (document.fullscreenElement || document.webkitFullscreenElement) === workspaceRoot;
}

function setRecordingView(active) {
  if (active === recordingViewActive()) return;
  const focused = document.activeElement;
  viewRevision++;
  if (active) priorOutline = { open: !outlinePanel.hidden, chosen: outlineVisibilityChosen };
  workspaceRoot.toggleAttribute('data-recording-view', active);
  // Entering the hold control starts paused, including when automatic playback was running.
  prompter.pause();
  for (const { node, slot, origin } of relocatedControls) {
    if (active) slot.append(node);
    else origin.after(node);
  }
  prompter.placeNextTopic();
  setOutlineOpen(active || priorOutline.open, false);
  if (!active) outlineVisibilityChosen = priorOutline.chosen;
  syncSourceControls();
  fullscreenButton.setAttribute('aria-pressed', String(active));
  labelAction(fullscreenButton, fullscreenLabel, active ? 'Exit full screen' : 'Full screen');
  fullscreenStatus.textContent = active ? 'Entered recording view.' : 'Exited recording view.';
  if (focused && focused !== document.body && focused.getClientRects().length) {
    if (document.activeElement === document.body) focused.focus({ preventScroll: true });
  } else fullscreenButton.focus({ preventScroll: true });
}

function observeNativeFullscreen() {
  const active = workspaceIsFullscreen();
  if (nativeActive === active) return;
  nativeActive = active;
  if (!active) {
    if (!requestedNativeExit && recordingViewActive()) setRecordingView(false);
    requestedNativeExit = false;
  } else if (!recordingViewActive()) {
    // A delayed browser grant can arrive after the presenter has already closed the view.
    syncNativeFullscreen();
  }
}

async function syncNativeFullscreen() {
  const entering = recordingViewActive();
  if (nativePending || entering === workspaceIsFullscreen()) return;
  if (entering && (navigator.standalone || matchMedia('(display-mode: standalone)').matches)) return;
  const owner = entering ? workspaceRoot : document;
  const action = entering ? owner.requestFullscreen || owner.webkitRequestFullscreen :
    owner.exitFullscreen || owner.webkitExitFullscreen;
  if (!action) return;
  const revision = viewRevision;
  nativePending = true;
  if (!entering) requestedNativeExit = true;
  try {
    await action.call(owner);
  } catch {
    // The recording layout also works in browsers and embeds that deny native fullscreen.
    if (!entering) requestedNativeExit = false;
  } finally {
    nativePending = false;
    observeNativeFullscreen();
    if (revision !== viewRevision) syncNativeFullscreen();
  }
}

fullscreenButton.addEventListener('click', () => {
  setRecordingView(!recordingViewActive());
  syncNativeFullscreen();
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing || event.repeat ||
      !recordingViewActive() || (welcome && !welcome.hidden)) return;
  if (event.target.closest?.('.toolbar-group')?.querySelector('.toolbar-group-toggle[aria-expanded="true"]')) return;
  event.preventDefault();
  setRecordingView(false);
  syncNativeFullscreen();
});
for (const type of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(type, observeNativeFullscreen);
window.addEventListener('pageshow', observeNativeFullscreen);

const shortcutsEnabled = byId('enable-shortcuts');
const shortcutSetting = 'atlasreid-video-log-shortcuts-enabled';
shortcutsEnabled.checked = readSaved(shortcutSetting) !== false;
const welcome = byId('welcome');
const loadDialog = byId('load-settings-dialog');
const recorder = byId('recorder');
const continueSetup = byId('continue-setup');
const resetSettings = byId('reset-settings');
const undoResetSettings = byId('undo-reset-settings');
let previousPreferences = null;
let hasSetup = [storageKey, outlineKey, prompterKey, timingKey, shortcutSetting, referenceKey,
  'atlasreid-video-log-canvas-title-v1'].some(key => readSaved(key) !== null);
let restoreReader = false;
let welcomeTrigger = null;
let settingsReadId = 0;
let loadTrigger = null;

function settingsBusy() {
  return cameraState === 'recording' || cameraState === 'finishing';
}
restartApp.disabled = false;
restartApp.addEventListener('click', async () => {
  if (preparingRestart || settingsBusy()) return;
  const feedback = byId('update-status');
  const beforeTake = recordingUrl;
  preparingRestart = restartApp.disabled = true;
  feedback.textContent = 'Preparing to restart…';
  try {
    const { prepareAppRestart } = await import('./pwa.mjs');
    await prepareAppRestart();
    if (settingsBusy() || recordingUrl !== beforeTake) {
      feedback.textContent = 'Restart postponed. Finish and save your take first.';
      return;
    }
    const losses = [];
    if (recordingUrl) losses.push('the take in this tab');
    if (image && !builtinReference) losses.push('your reference image');
    if (!outlineEdit.hidden && (titleInput.value !== logTitle || outlineText.value !== topics.join('\n'))) {
      losses.push('unsaved outline edits');
    }
    if (losses.length && !window.confirm('Restarting closes ' + losses.join(' and ') + '. Restart anyway?')) {
      feedback.textContent = 'Restart cancelled.';
      return;
    }
    window.location.reload();
  } catch (error) {
    feedback.textContent = error.message || 'Could not restart. Try again when connected.';
  } finally {
    preparingRestart = false;
    restartApp.disabled = settingsBusy();
  }
});
function settingsNotice(message) {
  byId(welcome.hidden ? 'settings-status' : 'welcome-status').textContent = message;
}
function closeSettingsLoader(returnFocus = false) {
  settingsReadId++;
  if (loadDialog.open) loadDialog.close();
  if (returnFocus) loadTrigger?.focus({ preventScroll: true });
  loadTrigger = null;
}
function currentSettings(includeDraft = true) {
  return {
    ...blankSettings(), reference: builtinReference, details: logDetails(),
    outline: includeDraft && !outlineEdit.hidden ? outlineWithDraft() :
      { title: logTitle, topics: [...topics], activeIndex, titleSelected, mode, spotlightHeld },
    timing: { ...timing }, prompter: prompter.preferences(), shortcutsEnabled: shortcutsEnabled.checked
  };
}
function persistSetup(settings) {
  const entries = [
    [storageKey, settings.details], [outlineKey, settings.outline], [timingKey, settings.timing],
    [prompterKey, settings.prompter], [shortcutSetting, settings.shortcutsEnabled], [referenceKey, settings.reference]
  ];
  const changed = [];
  try {
    for (const [key, value] of entries) {
      const previous = localStorage.getItem(key);
      const next = JSON.stringify(value);
      if (previous === next) continue;
      localStorage.setItem(key, next);
      changed.push([key, previous]);
    }
    return true;
  } catch {
    // Keep the previous complete local setup if quota fails partway through the group.
    try {
      for (const [key, previous] of changed.reverse()) {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      }
    } catch { /* Storage may have become inaccessible. */ }
    return false;
  }
}
function openRecorder(restoreFocus = false) {
  closeSettingsLoader();
  if (welcome.open) welcome.close();
  welcome.hidden = true;
  if (restoreReader) prompter.setOpen(true);
  restoreReader = false;
  hasSetup = true;
  const target = restoreFocus && welcomeTrigger?.isConnected && !welcomeTrigger.disabled
    ? welcomeTrigger : byId('recorder-heading');
  welcomeTrigger = null;
  target.focus({ preventScroll: true });
  if (target.id === 'recorder-heading') window.scrollTo(0, 0);
  draw();
}
function openWelcome(trigger = null) {
  if (settingsBusy() || welcome.open) return;
  closeSettingsLoader();
  if (cameraState === 'requesting' || cameraState === 'ready') closeCamera('Camera and microphone off.');
  restoreReader = !byId('floating-prompter').hidden;
  if (restoreReader) prompter.setOpen(false);
  continueSetup.hidden = byId('welcome-existing').hidden = !hasSetup;
  welcomeTrigger = trigger;
  recorder.hidden = byId('workspace-menu').hidden = false;
  welcome.hidden = false;
  welcome.showModal();
  byId('welcome-status').textContent = '';
  resetTopicDigits();
  welcome.scrollTop = 0;
  byId('welcome-heading').focus({ preventScroll: true });
  draw();
}
function dismissWelcome() {
  if (hasSetup) openRecorder(true);
  else applySetup(blankSettings(), 'Blank setup ready.');
}
function preferencesOnly(settings) {
  const { script, ...readerPreferences } = settings.prompter;
  return {
    details: { recordIndicator: settings.details.recordIndicator },
    outline: { mode: settings.outline.mode, spotlightHeld: settings.outline.spotlightHeld },
    timing: { ...settings.timing }, prompter: readerPreferences,
    shortcutsEnabled: settings.shortcutsEnabled
  };
}
function applyPreferences(settings) {
  tally.checked = settings.details.recordIndicator;
  ({ mode, spotlightHeld } = settings.outline);
  focusMode.checked = mode === 'focus';
  fullMode.checked = mode === 'full';
  clearSpotlight();
  spotlightFrom = revealFrom = 0;
  scrollStart = null;
  scrollFromIndex = activeIndex;
  revealStart = mode === 'focus' && topics.length > 1 ? performance.now() : null;
  Object.assign(timing, settings.timing);
  for (const [key, ms] of Object.entries(timing)) byId('timing-' + key).value = String(ms / 1000);
  prompter.restore(settings.prompter);
  shortcutsEnabled.checked = settings.shortcutsEnabled;
}
function applySetup(settings, message) {
  if (settingsBusy()) return;
  const persisted = persistSetup(settings);
  setReaderSettingsOpen(false);
  previousPreferences = null;
  if (undoResetSettings) {
    undoResetSettings.hidden = true;
    byId('reset-settings-status').textContent = '';
  }
  resetTopicDigits();
  restoreReader = false;
  prompter.setOpen(false);
  entry.value = settings.details.entry;
  locationField.value = settings.details.location;
  researcher.value = settings.details.researcher;
  ({ topics, activeIndex, title: logTitle, titleSelected } = settings.outline);
  applyPreferences(settings);
  setBuiltinReference(settings.reference);
  buildTopicList();
  setOutlineEditing(!topics.length && !logTitle, false);
  byId('outline-status').textContent = status.textContent = '';
  if (cueTarget.options.length && !cueTarget.disabled) cueTarget.value = titleSelected ? '[[title]]' : '[[topic:' + (activeIndex + 1) + ']]';
  openRecorder();
  settingsNotice(message + (persisted ? '' : ' This setup is active for this session. Browser storage could not save it.'));
}
function resetRecorderPreferences(undo) {
  if (settingsBusy() || (undo && !previousPreferences)) return;
  const feedback = byId('reset-settings-status');
  const next = undo ? previousPreferences : preferencesOnly(blankSettings());
  if (!undo) {
    const current = preferencesOnly(currentSettings(false));
    if (JSON.stringify(current) === JSON.stringify(next)) {
      feedback.textContent = 'Recorder preferences already use the defaults.';
      return;
    }
    previousPreferences = current;
  } else previousPreferences = null;
  if (loadDialog.open) {
    closeSettingsLoader();
    settingsNotice('Settings import cancelled.');
  }
  resetTopicDigits();
  applyPreferences(next);
  updateSelection();
  draw();
  const saved = persistSetup(currentSettings(false));
  if (undo && document.activeElement === undoResetSettings) resetSettings.focus({ preventScroll: true });
  undoResetSettings.hidden = !previousPreferences;
  feedback.textContent = (undo ? 'Previous recorder preferences restored.' : 'Recorder preferences reset.') +
    (saved ? '' : ' This change is active for this session. Browser storage could not save it.');
}
resetSettings?.addEventListener('click', () => resetRecorderPreferences(false));
undoResetSettings?.addEventListener('click', () => resetRecorderPreferences(true));
function saveSettingsFile() {
  let url;
  try {
    const settings = validateSettings(currentSettings());
    const blob = new Blob([JSON.stringify(settings, null, 2) + '\n'], { type: 'application/json' });
    url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'atlas-reid-video-log-settings.json';
    document.body.append(link);
    link.click();
    link.remove();
    settingsNotice('Settings exported as a JSON file.');
  } catch (error) {
    settingsNotice('Settings could not be saved. ' + error.message);
  } finally {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
if (welcome) {
  const settingsFile = byId('settings-file');
  const pasteButton = byId('load-settings-clipboard');
  const pasteForm = byId('load-settings-paste');
  const pasteField = byId('load-settings-json');
  const fallback = byId('settings-instructions-fallback');
  const feedback = byId('load-settings-status');

  function openLoader(event) {
    if (settingsBusy() || loadDialog.open) return;
    loadTrigger = event.currentTarget;
    pasteForm.hidden = fallback.hidden = true;
    pasteButton.setAttribute('aria-expanded', 'false');
    pasteField.value = settingsFile.value = feedback.textContent = '';
    pasteField.removeAttribute('aria-invalid');
    resetTopicDigits();
    loadDialog.showModal();
    loadDialog.scrollTop = 0;
    byId('load-settings-heading').focus({ preventScroll: true });
  }
  function stillReading(id) {
    return loadDialog.open && !settingsBusy() && id === settingsReadId;
  }
  async function loadSettings(source, pasted = false) {
    if (!loadDialog.open || settingsBusy()) return;
    const request = ++settingsReadId;
    const before = JSON.stringify(currentSettings());
    const referenceRequest = imageRequest;
    feedback.textContent = 'Reading settings…';
    try {
      let json = (typeof source === 'string' ? source : await source.text()).trim();
      if (!stillReading(request)) return;
      if (pasted) {
        // A model may wrap its entire reply in a single Markdown code block.
        const fenced = /^`{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n`{3}$/i.exec(json);
        if (fenced) json = fenced[1];
        if (!json) throw new Error('Paste the settings JSON first.');
      }
      let value;
      try { value = JSON.parse(json); }
      catch { throw new Error('Use a single JSON settings object.'); }
      const settings = validateSettings(value);
      if (JSON.stringify(currentSettings()) !== before || imageRequest !== referenceRequest) {
        throw new Error('The current setup changed while loading. Try again to replace it.');
      }
      applySetup(settings, 'Settings loaded.');
    } catch (error) {
      if (!stillReading(request)) return;
      feedback.textContent = 'Settings could not be loaded. ' + error.message;
      if (pasted) {
        pasteField.setAttribute('aria-invalid', 'true');
        pasteField.focus();
      }
    }
  }
  byId('load-settings').addEventListener('click', openLoader);
  byId('welcome-load').addEventListener('click', openLoader);
  byId('close-load-settings').addEventListener('click', () => closeSettingsLoader(true));
  loadDialog.addEventListener('cancel', event => { event.preventDefault(); closeSettingsLoader(true); });
  byId('load-settings-file').addEventListener('click', () => {
    if (settingsBusy()) return;
    settingsReadId++;
    feedback.textContent = '';
    settingsFile.click();
  });
  settingsFile.addEventListener('change', () => {
    const file = settingsFile.files[0];
    settingsFile.value = '';
    if (file) loadSettings(file);
  });
  pasteButton.addEventListener('click', async () => {
    const request = ++settingsReadId;
    pasteForm.hidden = false;
    pasteButton.setAttribute('aria-expanded', 'true');
    pasteField.removeAttribute('aria-invalid');
    pasteField.focus();
    feedback.textContent = 'Paste your settings JSON, then choose Load settings.';
    if (!navigator.clipboard?.readText) return;
    try {
      const contents = await navigator.clipboard.readText();
      if (stillReading(request) && contents.trim()) {
        pasteField.value = contents;
        feedback.textContent = 'Clipboard text ready. Choose Load settings to apply it.';
      }
    } catch { /* Native paste remains available in the text field. */ }
  });
  pasteField.addEventListener('input', () => {
    // A delayed clipboard permission response must not replace text just entered by hand.
    settingsReadId++;
    pasteField.removeAttribute('aria-invalid');
    feedback.textContent = '';
  });
  pasteForm.addEventListener('submit', event => {
    event.preventDefault();
    loadSettings(pasteField.value, true);
  });
  byId('copy-settings-instructions').addEventListener('click', async () => {
    const request = ++settingsReadId;
    const instructions = settingsPrompt();
    try {
      await navigator.clipboard.writeText(instructions);
      if (!stillReading(request)) return;
      fallback.hidden = true;
      feedback.textContent = 'Instructions copied. Paste them into your AI chat and describe your video log.';
    } catch {
      if (!stillReading(request)) return;
      const field = byId('settings-ai-instructions');
      field.value = instructions;
      fallback.hidden = false;
      field.focus();
      field.select();
      feedback.textContent = 'Copy the selected instructions into your AI chat.';
    }
  });
  byId('welcome-save').addEventListener('click', saveSettingsFile);
  byId('open-welcome').addEventListener('click', event => openWelcome(event.currentTarget));
  continueSetup.addEventListener('click', dismissWelcome);
  byId('dismiss-welcome').addEventListener('click', dismissWelcome);
  welcome.addEventListener('cancel', event => { event.preventDefault(); dismissWelcome(); });
  byId('start-blank').addEventListener('click', () => applySetup(blankSettings(), 'Blank setup ready.'));
  byId('start-example').addEventListener('click', () => applySetup(sampleSettings(), 'Harbour example ready.'));
  byId('save-settings').addEventListener('click', saveSettingsFile);
}
// Compact groups hide their individual controls when closed. Return focus to a visible owner.
function focusToolbarControl(control) {
  const toggle = control.closest('.toolbar-group')?.querySelector('.toolbar-group-toggle');
  const target = toggle?.getClientRects().length && toggle.getAttribute('aria-expanded') !== 'true' ? toggle : control;
  target.focus({ preventScroll: true });
}

function setupToolbarGroups() {
  const toolbar = document.querySelector('.live-toolbar');
  const groups = toolbar.querySelectorAll('.toolbar-group');
  if (!groups.length) return;
  let expanded = null;
  function close(returnFocus = false) {
    if (!expanded) return;
    const { toggle } = expanded;
    expanded = null;
    toggle.setAttribute('aria-expanded', 'false');
    if (returnFocus && toggle.getClientRects().length) toggle.focus({ preventScroll: true });
  }
  for (const group of groups) {
    const toggle = group.querySelector('.toolbar-group-toggle');
    const options = byId(toggle.getAttribute('aria-controls'));
    let radioArrow = false;
    toggle.addEventListener('click', () => {
      if (!toggle.getClientRects().length) return;
      radioArrow = false;
      const wasOpen = expanded?.group === group;
      close();
      if (!wasOpen) {
        expanded = { group, toggle };
        toggle.setAttribute('aria-expanded', 'true');
      }
      toggle.focus({ preventScroll: true });
    });
    options.addEventListener('keydown', event => {
      radioArrow = event.target.matches('input[type=radio]') && /^Arrow(Up|Down|Left|Right)$/.test(event.key);
    });
    options.addEventListener('keyup', event => {
      radioArrow = false;
      // An already checked radio does not dispatch another click when confirmed with Space.
      if (event.key === ' ' && event.target.matches('input[type=radio]:checked') && expanded?.group === group) close(true);
    });
    options.addEventListener('pointerdown', () => { radioArrow = false; });
    options.addEventListener('click', event => {
      // Native radio arrows change selection as they move focus. Leave the group open for the next arrow.
      const control = event.target.closest('button, input');
      if (!control || expanded?.group !== group || radioArrow) return;
      const focusHere = event.isTrusted || group.contains(document.activeElement);
      close();
      if (!focusHere) return;
      let target = toggle;
      if (control === outlineButton && !outlinePanel.hidden) {
        outlinePanel.tabIndex = -1;
        target = outlinePanel;
      }
      target.focus({ preventScroll: true });
    });
    group.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing || expanded?.group !== group) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    group.addEventListener('focusout', event => {
      // Crossing the container breakpoint can hide the focused option or its trigger.
      if (event.relatedTarget || event.target.getClientRects().length) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body || welcome.open) return;
        const target = toggle.getClientRects().length ? toggle :
          options.querySelector('button:enabled, input:checked:enabled') || fullscreenButton;
        target.focus({ preventScroll: true });
      });
    });
  }
  document.addEventListener('pointerdown', event => {
    if (expanded && !expanded.group.contains(event.target)) close(expanded.group.contains(document.activeElement));
  }, true);
  document.addEventListener('focusin', event => {
    if (expanded && !expanded.group.contains(event.target)) close();
  });
  function syncLayout() {
    if (expanded && !expanded.toggle.getClientRects().length) close();
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncLayout).observe(toolbar);
  window.addEventListener('resize', syncLayout);
}
setupToolbarGroups();

const shortcutControls = new Map();

for (const control of document.querySelectorAll('[aria-keyshortcuts]')) {
  const shortcut = control.getAttribute('aria-keyshortcuts');
  if (/^(?:Shift\+)?[A-Z]$/i.test(shortcut)) shortcutControls.set(shortcut.toLowerCase(), control);
}

shortcutsEnabled.addEventListener('change', () => {
  try { localStorage.setItem(shortcutSetting, JSON.stringify(shortcutsEnabled.checked)); }
  catch { /* The setting still applies to this session. */ }
});

// A short prefix window lets long outlines select topic 12 without flashing topic 1 in the video.
let topicDigits = '';
let topicTimer;
function resetTopicDigits() {
  clearTimeout(topicTimer);
  topicDigits = '';
}
function commitTopicDigits() {
  const number = Number(topicDigits);
  resetTopicDigits();
  if (number > 0) selectTopic(number - 1);
}
function typeTopicDigit(digit) {
  const number = Number(topicDigits + digit);
  if (number < 1 || number > topics.length) {
    resetTopicDigits();
    return;
  }
  topicDigits += digit;
  if (number * 10 > topics.length) commitTopicDigits();
  else {
    clearTimeout(topicTimer);
    topicTimer = setTimeout(commitTopicDigits, 800);
  }
}
document.addEventListener('focusin', resetTopicDigits);
document.addEventListener('pointerdown', resetTopicDigits);
window.addEventListener('blur', resetTopicDigits);
document.addEventListener('visibilitychange', resetTopicDigits);

function activateShortcut(control) {
  if (control.disabled) return;
  if (control === titleButton) {
    selectTitle();
  } else if (control === nextTopic) {
    nextTopic.click();
  } else if (control.name === 'camera-picture') {
    (control.checked ? byId('camera-live') : control).click();
  } else if (control.id === 'prompter-play' && !control.closest('[hidden]')) {
    prompter.scrollShortcut();
  } else if (!control.closest('[hidden]')) {
    if (control !== playback) control.click();
    else if (!playback.paused) playback.pause();
    else playback.play().catch(() => { recordStatus.textContent = 'Playback could not start. Use the video player to try again.'; });
  }
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.getModifierState('AltGraph')) return;
  const key = event.key.toLowerCase();
  if (!shortcutsEnabled.checked || welcome?.open || loadDialog.open) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const typing = target.isContentEditable || target.closest('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=range])');
  const shortcut = (event.shiftKey ? 'shift+' : '') + key;
  if (typing || event.ctrlKey || event.metaKey || event.altKey || (event.shiftKey && !shortcutControls.has(shortcut)) ||
      (target.closest('video') && key !== 'p')) {
    resetTopicDigits();
    return;
  }
  if (topicDigits && key === 'enter') {
    event.preventDefault();
    commitTopicDigits();
    return;
  }
  if (/^[0-9]$/.test(key) && topics.length) {
    event.preventDefault();
    typeTopicDigit(key);
    return;
  }
  resetTopicDigits();
  const control = shortcutControls.get(shortcut);
  if (recordingViewActive() && control?.closest('.tools-rail') && control !== cameraButton) return;
  if (control && !control.disabled) {
    event.preventDefault();
    activateShortcut(control);
  }
});

if (builtinReference) setBuiltinReference(builtinReference);
if (welcome) openWelcome();
else draw();
