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

function checkCache(worker, repair = false) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    // An older service worker can control this page without recognising this request.
    const timeout = setTimeout(() => finish(null), repair ? 30000 : 4000);
    function finish(reply) {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(reply);
    }
    channel.port1.onmessage = event => finish(event.data);
    channel.port1.onmessageerror = () => finish(null);
    try {
      worker.postMessage({ type: repair ? 'video-log:refresh-offline' : 'video-log:check-offline' }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(null);
    }
  });
}

async function checkNetworkPage() {
  if (!navigator.onLine) throw new Error('Connect to the internet to restart. No verified offline copy is available.');
  const response = await fetch(new URL('index.html', import.meta.url), { cache: 'reload' });
  if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) {
    throw new Error('The recorder page could not be refreshed. Try again when connected.');
  }
}

let restart = checkNetworkPage;
let pendingRestart;
export function prepareAppRestart() {
  if (!pendingRestart) pendingRestart = restart().finally(() => { pendingRestart = null; });
  return pendingRestart;
}

async function showOfflineStatus() {
  const write = statusText('[data-pwa-offline]');
  const updateText = statusText('#update-status');
  const checkButton = document.getElementById('check-updates');
  const version = document.documentElement.dataset.pwaVersion;
  statusText('[data-pwa-version-label]')(version || 'Unknown');
  write('Checking offline copy…');
  const workers = navigator.serviceWorker;
  if (!window.isSecureContext || !workers || typeof MessageChannel !== 'function') {
    write(window.isSecureContext ? 'Offline use unavailable' : 'Offline use needs HTTPS or localhost');
    updateText('Update checks are unavailable in this browser context.');
    if (checkButton) checkButton.disabled = true;
    return;
  }
  const scope = new URL('./', import.meta.url).href;
  const workerURL = new URL('sw.js', scope).href;
  const watched = new WeakSet();
  let registration;
  let registering;
  let setupFailed = false;
  let installFailed = false;
  let manualCheck = 'idle';
  let generation = 0;

  function showUpdate(message) {
    if (pendingRestart) return;
    if (manualCheck === 'offline') updateText('You’re offline. Connect to check for updates.');
    else if (manualCheck === 'failed') updateText('Couldn’t check for updates. Try again when connected.');
    else if (installFailed) updateText('The update could not be installed. Try checking again.');
    else if (manualCheck === 'checking') updateText(message || 'Checking for updates…');
    else updateText(message);
  }

  async function refresh() {
    const current = ++generation;
    if (!registration) {
      write(setupFailed ? 'Offline setup failed' : 'Checking offline copy…');
      showUpdate(setupFailed && manualCheck === 'checked' ? 'Couldn’t verify the installed version.' : '');
      return;
    }
    const { installing, waiting, active } = registration;
    for (const worker of [installing, waiting, active]) {
      if (!worker || watched.has(worker)) continue;
      watched.add(worker);
      let firstInstall = worker === installing || worker === waiting;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') firstInstall = false;
        if (worker.state === 'redundant' && firstInstall) {
          installFailed = true;
          if (!registration.active) setupFailed = true;
        }
        refresh();
      });
    }
    if (installing || waiting || active?.state === 'activating') {
      write(waiting ? 'Finishing offline setup…' : 'Saving offline copy…');
      showUpdate(manualCheck === 'idle' && !active ? '' : 'Installing the update…');
      return;
    }
    if (!active) {
      write(setupFailed ? 'Offline setup failed' : 'Offline copy unavailable');
      showUpdate(manualCheck === 'checked' ? 'Couldn’t verify the installed version.' : '');
      return;
    }
    if (active.state !== 'activated' || workers.controller !== active || active.scriptURL !== workerURL) {
      write('Reload to check offline copy');
      showUpdate(manualCheck === 'checked' ? 'Couldn’t verify the version controlling this page.' : '');
      return;
    }
    const reply = await checkCache(active).catch(() => null);
    if (generation !== current || workers.controller !== active) return;
    if (reply?.type !== 'video-log:offline-status' || reply.scope !== scope || !version ||
        typeof reply.version !== 'string' || !reply.version.trim() || typeof reply.ready !== 'boolean') {
      write('Offline copy unverified');
      showUpdate(manualCheck === 'checked' ? 'Couldn’t verify the installed version.' : '');
    } else if (!reply.ready) {
      write('Offline copy incomplete');
      showUpdate(manualCheck === 'checked' ? 'The offline copy is incomplete. Restart while online to refresh it.' : '');
    } else if (reply.version === version) {
      write('Ready offline');
      showUpdate(manualCheck === 'checked' ? 'You’re up to date.' : '');
    } else {
      write(`Version ${reply.version} ready offline`);
      showUpdate(`Version ${reply.version} is ready. Restart the app to use it.`);
    }
  }
  function observe(found) {
    if (found?.scope === scope && registration !== found) {
      registration = found;
      found.addEventListener('updatefound', () => {
        installFailed = false;
        refresh();
      });
    }
    refresh();
  }
  async function register() {
    try {
      const found = await workers.register(workerURL, { scope, updateViaCache: 'none' });
      setupFailed = found.scope !== scope;
      observe(found);
    } catch {
      setupFailed = true;
      // An offline launch can retain its working registration when a network check fails.
      observe(await workers.getRegistration(scope).catch(() => null));
    }
    return registration;
  }
  function ensureRegistration() {
    if (!registering) registering = register().finally(() => { registering = null; });
    return registering;
  }

  function usableRegistration() {
    return registration?.active || registration?.installing || registration?.waiting
      ? registration : ensureRegistration();
  }

  function waitForController(found) {
    return new Promise((resolve, reject) => {
      const listening = new Set();
      const timer = setTimeout(() => finish(null), 30000);
      function finish(worker) {
        clearTimeout(timer);
        found.removeEventListener('updatefound', inspect);
        workers.removeEventListener('controllerchange', inspect);
        for (const item of listening) item.removeEventListener('statechange', inspect);
        if (worker) resolve(worker);
        else reject(new Error('The app update could not finish. Try restarting again.'));
      }
      function inspect() {
        const { installing, waiting, active } = found;
        if (installFailed || (!installing && !waiting && !active)) { finish(null); return; }
        for (const worker of [installing, waiting, active]) {
          if (!worker || listening.has(worker)) continue;
          listening.add(worker);
          worker.addEventListener('statechange', inspect);
        }
        if (!installing && !waiting && active?.state === 'activated' &&
            active === workers.controller && active.scriptURL === workerURL) finish(active);
      }
      found.addEventListener('updatefound', inspect);
      workers.addEventListener('controllerchange', inspect);
      inspect();
    });
  }

  restart = async () => {
    const online = navigator.onLine;
    installFailed = false;
    updateText(online ? 'Refreshing the app and offline copy…' : 'Verifying the offline copy…');
    try {
      const found = await usableRegistration();
      if (!found && !workers.controller) return await checkNetworkPage();
      if (!found) throw new Error('The installed app could not be verified. Try again.');
      if (online) await found.update();
      const worker = await waitForController(found);
      const reply = await checkCache(worker, online);
      const type = online ? 'video-log:refresh-result' : 'video-log:offline-status';
      if (worker !== workers.controller || reply?.type !== type || reply.scope !== scope ||
          typeof reply.version !== 'string' || !reply.version.trim() || reply.ready !== true) {
        throw new Error(online ? 'The offline copy could not be refreshed. Try restarting again.' :
          'The offline copy is missing or incomplete. Connect to the internet to restart.');
      }
    } catch (error) {
      const message = error instanceof TypeError ? 'The app could not be refreshed. Check your connection and try again.' : error.message;
      updateText(message);
      throw new Error(message);
    } finally {
      await refresh();
    }
  };

  checkButton?.addEventListener('click', async () => {
    if (checkButton.disabled) return;
    checkButton.disabled = true;
    manualCheck = 'checking';
    installFailed = false;
    updateText('Checking for updates…');
    try {
      if (!navigator.onLine) {
        manualCheck = 'offline';
      } else {
        const found = await usableRegistration();
        if (!found) throw new Error('No service worker registration');
        await found.update();
        manualCheck = 'checked';
      }
    } catch {
      manualCheck = navigator.onLine ? 'failed' : 'offline';
    } finally {
      await refresh();
      checkButton.disabled = false;
    }
  });
  if (checkButton) checkButton.disabled = false;
  workers.addEventListener('controllerchange', refresh);
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  window.addEventListener('offline', refresh);
  window.addEventListener('online', () => {
    if (manualCheck === 'offline') manualCheck = 'idle';
    refresh();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  const settings = document.getElementById('recorder-settings');
  settings?.addEventListener('toggle', () => { if (settings.open && registration) refresh(); });
  await ensureRegistration();
}

showDisplayMode();
showOfflineStatus().catch(() => statusText('[data-pwa-offline]')('Offline setup unavailable'));
