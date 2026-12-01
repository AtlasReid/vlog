import { renderFrame } from './frame.mjs';
import { sampleSettings } from './settings.mjs';

const guide = [
  ['Recording & preview', [
    ['enable-camera', 'Enable or turn off camera and mic'], ['record-log', 'Start or stop a take'],
    ['mute-mic', 'Mute or unmute the microphone'], ['camera-blank', 'Switch between black and live video'],
    ['camera-freeze', 'Freeze or resume live video'], ['recorded-log', 'Play or pause the last take'], ['download-log', 'Download the recorded video'],
    ['toggle-fullscreen', 'Enter or exit the full-screen recording layout'], ['tally-preview', 'Preview the REC indicator'],
    ['add-still', 'Add or replace a reference image'], ['remove-still', 'Remove the reference image'],
    ['export-frame', 'Save the composed frame as a PNG']
  ]],
  ['Outline & spotlight', [
    ['open-outline', 'Open or close the outline'], ['select-title', 'Select the title'],
    [null, 'Select a topic by number', '1, 2, …'], ['next-topic', 'Select the next topic'],
    ['outline-focus', 'Show the active heading'], ['outline-full', 'Keep the full outline on screen'],
    ['spotlight-heading', 'Briefly spotlight the selection'], ['pin-spotlight', 'Hold or release the spotlight']
  ]],
  ['Teleprompter', [
    ['toggle-prompter', 'Open or close the private reader'],
    ['prompter-play', 'Hold to scroll in full screen, or use the selected playback mode in setup'], ['prompter-restart', 'Restart the script']
  ]]
];

const guideElement = document.getElementById('welcome-shortcuts');
for (const [heading, rows] of guide) {
  const section = document.createElement('section');
  const title = document.createElement('h3');
  title.textContent = heading;
  const list = document.createElement('dl');
  for (const [id, description, printedKeys] of rows) {
    const keys = printedKeys || document.getElementById(id).getAttribute('aria-keyshortcuts');
    if (!keys?.trim()) continue;
    const term = document.createElement('dt');
    term.textContent = description;
    const key = document.createElement('kbd');
    key.textContent = keys;
    const definition = document.createElement('dd');
    definition.append(key);
    const row = document.createElement('div');
    row.append(term, definition);
    list.append(row);
  }
  if (list.childElementCount) {
    section.append(title, list);
    guideElement.append(section);
  }
}

const photo = document.getElementById('harbour-sample');
const canvas = document.getElementById('welcome-frame');
function paintExample() {
  const context = canvas.getContext('2d');
  if (!context || !photo.naturalWidth) return;
  const sample = sampleSettings();
  renderFrame(context, {
    ...sample.details, image: photo, topics: sample.outline.topics, activeIndex: 0,
    contextOpacity: .72, outlineExpansion: 1, elapsedMs: 12000
  });
  canvas.hidden = false;
}
if (photo.complete) paintExample();
else photo.addEventListener('load', paintExample, { once: true });
