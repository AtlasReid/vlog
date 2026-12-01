const format = 'atlasreid-video-log-settings';
const version = 1;

export const prompterLayout = Object.freeze({
  width: { min: 25, max: 100, initial: 100 },
  height: { min: 60, max: 160, initial: 100 },
  offsetX: { min: -100, max: 100, initial: 0 },
  offsetY: { min: 0, max: 100, initial: 0 },
  fontScale: { min: 75, max: 175, initial: 100 }
});
const defaultLayout = { autoWidth: true };
for (const [key, { initial }] of Object.entries(prompterLayout)) defaultLayout[key] = initial;

export const timingDefaults = Object.freeze({
  outlineFadeIn: 200, outlineHold: 3000, outlineFadeOut: 450, topicScroll: 420,
  spotlightFadeIn: 250, spotlightHold: 3000, spotlightFadeOut: 450
});

export function validTiming(ms) {
  return Number.isSafeInteger(ms) && ms >= 0 && ms % 10 === 0;
}

export function blankSettings() {
  return {
    format, version, reference: null,
    details: { entry: '', location: '', researcher: '', recordIndicator: true },
    outline: { title: '', topics: [], activeIndex: 0, titleSelected: false, mode: 'focus', spotlightHeld: false },
    timing: { ...timingDefaults },
    prompter: { script: '', speed: 35, wordsPerMinute: 150, hold: false, karaoke: false, ...defaultLayout },
    shortcutsEnabled: true
  };
}

export function sampleSettings() {
  const settings = blankSettings();
  settings.reference = 'harbour';
  settings.details.entry = '001';
  settings.details.location = 'Harbour quay';
  settings.outline.title = 'Harbour field log';
  settings.outline.titleSelected = true;
  settings.outline.topics = ['Conditions at the quay', 'Incoming tide', 'Next observation'];
  settings.prompter.karaoke = true;
  settings.prompter.script = [
    '[[title]]\nThis morning I’m watching the tide from the harbour quay.',
    '[[topic:1]]\nThe water inside the harbour wall is still. A light wind is picking up.',
    '[[topic:2]]\nThe tide has just covered the lowest step. Two more steps are still dry.',
    '[[topic:3]]\nI’ll come back at low tide and photograph the same steps from here.'
  ].join('\n\n');
  return settings;
}

export function settingsPrompt() {
  const layoutRanges = Object.entries(prompterLayout)
    .map(([key, { min, max }]) => `${key} ${min} to ${max}`).join(', ');
  return `Turn my recording brief into a complete setup for the Atlas Reid video log recorder. If I haven’t given you a brief yet, ask what the video log should cover. Once you have the brief, use my headings and spoken script if supplied, or write them from the brief. Return only one valid JSON object, without Markdown fences or commentary.

Follow the example’s exact case-sensitive keys, nesting and JSON types. Include every field and use only the listed keys. Keep format equal to "${format}" and version equal to the number ${version}. Use double-quoted strings, unquoted numbers and true or false for booleans. Keep the example’s timing and reader preferences unless my brief specifies others.

Log and outline
- Set reference to null unless I ask for the built-in "harbour" photo. entry, location and researcher are trimmed single-line strings, each at most 96 UTF-16 code units. Leave unspecified details empty. Keep entry as a string to preserve leading zeros. recordIndicator controls the REC preview.
- title is a trimmed single-line string of at most 160 UTF-16 code units. topics is an ordered array of nonempty, trimmed single-line headings. An empty title or empty array is valid.
- activeIndex is a zero-based integer indexing topics. Use 0 for an empty array. Set titleSelected to true only for a nonempty title, and always to true when the title is the only item.
- mode is "focus" to briefly show neighbouring headings or "full" to keep the outline visible. spotlightHeld keeps the selected heading or title spotlighted. shortcutsEnabled controls single-key shortcuts.

Timing and teleprompter
- Each timing field is a duration in milliseconds. Use multiples of 10 from 0 through 9,007,199,254,740,990. The example gives the default durations.
- script is one JSON string. Encode line breaks as \\n and escape quotation marks and backslashes. speed is a whole number from 1 to 200 pixels per second for ordinary scrolling. wordsPerMinute is a whole number from 30 to 400 for karaoke. hold enables press-and-hold scrolling in the standard view. karaoke enables word highlighting and automatic outline cues.
- autoWidth enables automatic reader width. Use integer percentages within these ranges (${layoutRanges}). Negative offsetX moves left, positive moves right, and offsetY moves down from the top.

Spoken script cues
- To cue an outline change, set karaoke to true. Put [[title]] before the title passage, or [[topic:1]], [[topic:2]] and so on before the matching topic passages. Topic cues are one-based, so [[topic:1]] selects topics[0]. Use existing targets, exact lowercase spelling and plain digits beginning with 1–9, without spaces or leading zeros.
- Cues may appear inline or on their own lines. Recognised cues are hidden in both reading modes. Karaoke playback applies a cue to the next spoken word (or the current word if placed inside it). Opening cues fire at playback start and trailing cues at completion. At the same word boundary the last available target wins. Other bracketed text such as [[pause]] remains literal.

Example JSON to adapt to my brief
${JSON.stringify(sampleSettings(), null, 2)}`;
}

function requireFields(value, name, keys, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  for (const key of keys) {
    if (!Object.hasOwn(value, key) && !optional.includes(key)) throw new Error(`Missing ${name}.${key}.`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`Unknown field ${name}.${key}.`);
  }
}

function boolean(value, name) {
  if (typeof value !== 'boolean') throw new Error(`${name} must be true or false.`);
}

function singleLine(value, name, maxLength = Infinity) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error(`${name} must be a single line of text.`);
  if (value.length > maxLength) throw new Error(`${name} can contain up to ${maxLength} characters.`);
  if (value.trim() !== value) throw new Error(`Remove leading or trailing whitespace from ${name}.`);
}

function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
}

export function validateSettings(value) {
  if (value?.format !== format) throw new Error(`The settings JSON must use the format "${format}".`);
  if (value.version !== version) throw new Error('This recorder supports settings file version 1.');
  const schema = blankSettings();
  requireFields(value, 'settings', Object.keys(schema), ['reference']);
  for (const name of ['details', 'outline', 'timing', 'prompter']) {
    // Version 1 exports from before adjustable reader layout omit these preferences.
    requireFields(value[name], name, Object.keys(schema[name]), name === 'prompter' ? Object.keys(defaultLayout) : []);
  }
  const { details, outline, timing, prompter, shortcutsEnabled } = value;
  const reference = Object.hasOwn(value, 'reference') ? value.reference : null;
  if (reference !== null && reference !== 'harbour') throw new Error('reference must be null or “harbour”.');
  for (const key of ['entry', 'location', 'researcher']) singleLine(details[key], 'details.' + key, 96);
  boolean(details.recordIndicator, 'details.recordIndicator');
  singleLine(outline.title, 'outline.title', 160);
  if (!Array.isArray(outline.topics)) throw new Error('outline.topics must be a list of talking points.');
  for (const [index, topic] of outline.topics.entries()) {
    const name = `outline.topics[${index}]`;
    singleLine(topic, name);
    if (!topic) throw new Error(`${name} must contain a talking point.`);
  }
  integer(outline.activeIndex, 'outline.activeIndex', 0, Math.max(0, outline.topics.length - 1));
  boolean(outline.titleSelected, 'outline.titleSelected');
  if (outline.titleSelected && !outline.title) throw new Error('Enter an outline.title to select the title.');
  if (outline.title && !outline.topics.length && !outline.titleSelected) {
    throw new Error('Set outline.titleSelected to true when the title is the only item.');
  }
  if (!['focus', 'full'].includes(outline.mode)) throw new Error('outline.mode must be “focus” or “full”.');
  boolean(outline.spotlightHeld, 'outline.spotlightHeld');
  for (const [key, ms] of Object.entries(timing)) {
    if (!validTiming(ms)) throw new Error(`timing.${key} must be zero or a positive whole number of milliseconds in steps of 10.`);
  }
  if (typeof prompter.script !== 'string') throw new Error('prompter.script must be text.');
  integer(prompter.speed, 'prompter.speed', 1, 200);
  integer(prompter.wordsPerMinute, 'prompter.wordsPerMinute', 30, 400);
  boolean(prompter.hold, 'prompter.hold');
  boolean(prompter.karaoke, 'prompter.karaoke');
  if (Object.hasOwn(prompter, 'autoWidth')) boolean(prompter.autoWidth, 'prompter.autoWidth');
  for (const [key, { min, max }] of Object.entries(prompterLayout)) {
    if (Object.hasOwn(prompter, key)) integer(prompter[key], 'prompter.' + key, min, max);
  }
  boolean(shortcutsEnabled, 'shortcutsEnabled');
  return {
    format, version, reference, details: { ...details }, outline: { ...outline, topics: [...outline.topics] },
    timing: { ...timing }, prompter: { ...schema.prompter, ...prompter }, shortcutsEnabled
  };
}
