function statusText(selector) {
  const fields = document.querySelectorAll(selector);
  return value => {
    for (const field of fields) {
      if (field.textContent !== value) field.textContent = value;
    }
  };
}

function showDisplayMode() {
  const write = statusText('[data-pwa-display]');
  const standalone = matchMedia('(display-mode: standalone)');
  const update = () => {
    // Entering fullscreen temporarily masks the original window's display mode.
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    write(standalone.matches || navigator.standalone === true ? 'Standalone app' : 'Browser tab');
  };
  if (standalone.addEventListener) standalone.addEventListener('change', update);
  else standalone.addListener(update);
  document.addEventListener('fullscreenchange', update);
  document.addEventListener('webkitfullscreenchange', update);
  window.addEventListener('pageshow', update);
  update();
}

function checkCache(worker) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    // An older service worker can control this page without recognising this request.
    const timeout = setTimeout(() => finish(null), 4000);
    function finish(reply) {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(reply);
    }
    channel.port1.onmessage = event => finish(event.data);
    channel.port1.onmessageerror = () => finish(null);
    try {
      worker.postMessage({ type: 'video-log:check-offline' }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(null);
    }
  });
}

async function showOfflineStatus() {
  const write = statusText('[data-pwa-offline]');
  write('Checking offline copy…');
  if (!window.isSecureContext) { write('Offline use needs HTTPS or localhost'); return; }
  const workers = navigator.serviceWorker;
  if (!workers || typeof MessageChannel !== 'function') { write('Offline use unavailable'); return; }
  const scope = new URL('./', import.meta.url).href;
  const workerURL = new URL('sw.js', scope).href;
  const version = document.documentElement.dataset.pwaVersion;
  const watched = new WeakSet();
  let registration;
  let failed = false;
  let generation = 0;

  async function refresh() {
    const current = ++generation;
    if (!registration) { write(failed ? 'Offline setup failed' : 'Checking offline copy…'); return; }
    const { installing, waiting, active } = registration;
    for (const worker of [installing, waiting, active]) {
      if (!worker || watched.has(worker)) continue;
      watched.add(worker);
      worker.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !registration.active) failed = true;
        refresh();
      });
    }
    if (installing || active?.state === 'activating') { write('Saving offline copy…'); return; }
    if (waiting) { write('Reload to finish offline setup'); return; }
    if (!active) { write(failed ? 'Offline setup failed' : 'Offline copy unavailable'); return; }
    if (active.state !== 'activated' || workers.controller !== active || active.scriptURL !== workerURL) {
      write('Reload to check offline copy');
      return;
    }
    const reply = await checkCache(active).catch(() => null);
    if (generation !== current || workers.controller !== active) return;
    if (reply?.type !== 'video-log:offline-status' || reply.scope !== scope || !version) {
      write('Offline copy unverified');
    } else if (reply.version !== version) {
      write('Offline copy needs an update');
    } else if (reply.ready === true) {
      write('Ready offline');
    } else {
      write(reply.ready === false ? 'Offline copy incomplete' : 'Offline copy unverified');
    }
  }
  function observe(found) {
    if (!found || found.scope !== scope) return;
    if (registration !== found) {
      registration = found;
      found.addEventListener('updatefound', refresh);
    }
    refresh();
  }
  workers.addEventListener('controllerchange', refresh);
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  window.addEventListener('offline', refresh);
  window.addEventListener('online', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  const settings = document.getElementById('recorder-settings');
  settings.addEventListener('toggle', () => { if (settings.open && registration) refresh(); });
  try {
    const found = await workers.register(workerURL, { scope });
    if (found.scope === scope) observe(found);
    else write('Offline copy unverified');
  } catch {
    // An update request can fail offline while a working installed copy still controls the page.
    failed = true;
    observe(await workers.getRegistration(scope));
    if (!registration) refresh();
  }
}

showDisplayMode();
showOfflineStatus().catch(() => statusText('[data-pwa-offline]')('Offline setup unavailable'));
