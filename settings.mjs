const format = 'atlasreid-video-log-settings';
const version = 1;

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
    prompter: { script: '', speed: 35, wordsPerMinute: 150, hold: false, karaoke: false },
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
  if (value?.format !== format) throw new Error('Choose a video log settings JSON file exported by this recorder.');
  if (value.version !== version) throw new Error('This recorder supports settings file version 1.');
  const schema = blankSettings();
  requireFields(value, 'settings', Object.keys(schema), ['reference']);
  for (const name of ['details', 'outline', 'timing', 'prompter']) {
    requireFields(value[name], name, Object.keys(schema[name]));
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
  boolean(shortcutsEnabled, 'shortcutsEnabled');
  return {
    format, version, reference, details: { ...details }, outline: { ...outline, topics: [...outline.topics] },
    timing: { ...timing }, prompter: { ...prompter }, shortcutsEnabled
  };
}
