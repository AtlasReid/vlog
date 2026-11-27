const formats = [
  'video/mp4;codecs=avc1.42E028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm', 'video/mp4'
];

function supportedFormats() {
  const Recorder = globalThis.MediaRecorder;
  if (!Recorder) return [];
  return formats.filter(format => !Recorder.isTypeSupported || Recorder.isTypeSupported(format));
}

function setAudioMuted(stream, muted) {
  const enabled = !muted;
  for (const track of stream?.getAudioTracks() || []) {
    if (track.enabled !== enabled) track.enabled = enabled;
  }
}

function startRecorder(stream, muted) {
  setAudioMuted(stream, muted);
  for (const mimeType of [...supportedFormats(), '']) {
    let recorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      setAudioMuted(recorder.stream, muted);
      recorder.start(1000);
      return recorder;
    } catch {
      // Some encoders pass isTypeSupported but reject this track combination on start.
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* Continue with another encoder. */ }
      }
    }
  }
  throw new Error('The browser could not start a video encoder. Enable the camera and try again.');
}

function startPreview(preview, signal) {
  return new Promise((resolve, reject) => {
    let playing = false;
    const changed = () => {
      if (playing && (preview.readyState === undefined || (preview.readyState >= 2 && preview.videoWidth && preview.videoHeight))) finish();
    };
    const failed = () => finish(new Error('The camera preview could not start. Enable the camera again.'));
    const cancelled = () => finish(new Error('Camera setup was cancelled.'));
    const events = ['loadeddata', 'playing', 'resize'];
    const timeout = setTimeout(failed, 12000);
    function finish(error) {
      clearTimeout(timeout);
      events.forEach(name => preview.removeEventListener?.(name, changed));
      preview.removeEventListener?.('error', failed);
      signal.removeEventListener('abort', cancelled);
      if (error) reject(error);
      else resolve();
    }
    events.forEach(name => preview.addEventListener?.(name, changed));
    preview.addEventListener?.('error', failed);
    signal.addEventListener('abort', cancelled, { once: true });
    Promise.resolve().then(() => preview.play()).then(() => { playing = true; changed(); }, failed);
  });
}

function deviceError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new Error('Allow camera and microphone access in your browser settings, then try again.');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new Error('Connect a camera and microphone, then try again.');
    case 'NotReadableError':
    case 'AbortError':
      return new Error('The camera or microphone is unavailable. Close other apps using it and try again.');
    default:
      return new Error('Could not open the camera and microphone. Check your devices and try again.');
  }
}

function stopTracks(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export class VideoCapture extends EventTarget {
  #setup = null;
  #preview = null;
  #stream = null;
  #canvasStream = null;
  #session = null;
  #muted = false;
  #onTrackEnded = () => this.#interrupt('The camera or microphone disconnected.');
  #onCanvasEnded = () => this.#interrupt('The browser stopped capturing the video frame.');

  get audioStream() {
    return this.#stream;
  }

  get muted() {
    return this.#muted;
  }

  setMuted(muted) {
    this.#muted = Boolean(muted);
    setAudioMuted(this.#stream, this.#muted);
    setAudioMuted(this.#session?.recorder.stream, this.#muted);
  }

  get mimeType() {
    return this.#session?.recorder.mimeType || supportedFormats()[0] || '';
  }

  async enable(previewElement) {
    if (this.#session) throw new Error('Finish the recording before opening the camera again.');
    const requestedMute = this.#muted;
    this.release();
    if (globalThis.isSecureContext === false) {
      throw new Error('Open the recorder over HTTPS or localhost to use the camera and microphone.');
    }
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      throw new Error('This browser cannot record video. Open the recorder in a browser with camera and microphone recording support.');
    }
    this.#muted = requestedMute;
    const setup = new AbortController();
    this.#setup = setup;
    // A browser permission prompt can outlive the page's Cancel action.
    const cancelled = new Promise((_, reject) => setup.signal.addEventListener('abort', () => reject(new Error('Camera setup was cancelled.')), { once: true }));
    try {
      await Promise.race([this.#openPreview(previewElement, setup.signal), cancelled]);
    } catch (error) {
      if (this.#setup === setup) this.release();
      throw error;
    } finally {
      if (this.#setup === setup) this.#setup = null;
    }
  }

  async #openPreview(previewElement, signal) {
    let stream;
    try {
      const video = {
        facingMode: { ideal: 'user' }, width: { ideal: 1920 }, height: { ideal: 1080 },
        aspectRatio: { ideal: 16 / 9 }, frameRate: { ideal: 30 }
      };
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
      } catch (error) {
        if (signal.aborted || error?.name !== 'OverconstrainedError') throw error;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      }
    } catch (error) {
      if (signal.aborted) throw new Error('Camera setup was cancelled.');
      throw deviceError(error);
    }
    if (signal.aborted) {
      stopTracks(stream);
      throw new Error('Camera setup was cancelled.');
    }
    this.#stream = stream;
    setAudioMuted(stream, this.#muted);
    this.#preview = previewElement;
    if (![stream.getVideoTracks(), stream.getAudioTracks()].every(tracks => tracks.some(track => track.readyState === 'live'))) {
      throw new Error('A working camera and microphone are both needed to record.');
    }
    for (const track of stream.getTracks()) track.addEventListener('ended', this.#onTrackEnded);
    previewElement.muted = true;
    previewElement.playsInline = true;
    previewElement.srcObject = stream;
    await startPreview(previewElement, signal);
  }

  start(canvas) {
    if (this.#session) throw new Error('A recording is already in progress.');
    if (!this.#stream || this.#setup) throw new Error('Enable the camera and microphone before recording.');
    let recorder;
    try {
      const stream = arguments.length ? this.#composeStream(canvas) : this.#stream;
      recorder = startRecorder(stream, this.#muted);
    } catch (error) {
      this.release();
      throw error;
    }
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const session = {
      recorder, done, finish, chunks: [], started: performance.now(), createdAt: new Date().toISOString(),
      stopped: null, stopRequested: false, interruption: '', timeout: null
    };
    this.#session = session;
    recorder.ondataavailable = event => {
      if (this.#session === session && event.data?.size) session.chunks.push(event.data);
    };
    recorder.onerror = () => this.#interrupt('The browser interrupted this recording.');
    recorder.onstop = () => {
      if (!session.stopRequested && !session.interruption) session.interruption = 'The recording ended unexpectedly.';
      this.#finish(session);
    };
  }

  #composeStream(canvas) {
    if (canvas?.width !== 1920 || canvas.height !== 1080) throw new Error('The recording frame must be a 1920 × 1080 canvas.');
    if (typeof canvas.captureStream !== 'function' || !globalThis.MediaStream) {
      throw new Error('This browser cannot record the composed video frame. Try another browser.');
    }
    try {
      this.#canvasStream = canvas.captureStream(30);
    } catch (error) {
      if (error?.name === 'SecurityError') throw new Error('This image prevents video capture. Remove it and try again.');
      throw new Error('The browser could not capture the video frame.');
    }
    const video = this.#canvasStream.getVideoTracks().find(track => track.readyState === 'live');
    const audio = this.#stream.getAudioTracks().find(track => track.readyState === 'live');
    if (!video || !audio) throw new Error('The recording needs a live video frame and microphone. Enable the camera again.');
    video.addEventListener('ended', this.#onCanvasEnded);
    return new MediaStream([video, audio]);
  }

  async stop() {
    const session = this.#session;
    if (!session) throw new Error('There is no recording to stop.');
    session.stopRequested = true;
    this.#stopRecorder(session);
    const { recording, message } = await session.done;
    if (!recording) throw new Error(message || 'The browser returned an empty recording. Please try again.');
    return recording;
  }

  #stopRecorder(session) {
    if (session.stopped !== null) return;
    session.stopped = performance.now();
    // Normally the final dataavailable event arrives immediately before stop.
    // A disconnected device can leave some implementations without either event.
    session.timeout = setTimeout(() => {
      session.interruption ||= 'The browser could not finish the recording normally.';
      this.#finish(session);
    }, 8000);
    try {
      if (session.recorder.state !== 'inactive') session.recorder.stop();
    } catch {
      session.interruption ||= 'The browser could not finish the recording normally.';
      this.#finish(session);
    } finally {
      this.#releaseSources();
    }
  }

  #interrupt(message) {
    const session = this.#session;
    if (session) {
      session.interruption ||= message;
      this.#stopRecorder(session);
    } else if (this.#stream) {
      this.release();
      this.dispatchEvent(new CustomEvent('interrupted', { detail: { message } }));
    }
  }

  #finish(session) {
    if (this.#session !== session) return;
    const detail = { message: session.interruption };
    if (session.chunks.length) {
      const type = session.chunks.find(chunk => chunk.type.startsWith('video/'))?.type || session.recorder.mimeType || '';
      detail.recording = {
        blob: new Blob(session.chunks, { type }),
        durationMs: Math.max(0, Math.round((session.stopped ?? performance.now()) - session.started)),
        createdAt: session.createdAt
      };
    }
    this.#session = null;
    clearTimeout(session.timeout);
    session.recorder.onerror = session.recorder.ondataavailable = session.recorder.onstop = null;
    this.release();
    session.finish(detail);
    if (detail.message && !session.stopRequested) this.dispatchEvent(new CustomEvent('interrupted', { detail }));
  }

  release() {
    this.#setup?.abort();
    this.#setup = null;
    const session = this.#session;
    this.#session = null;
    if (session) {
      clearTimeout(session.timeout);
      session.recorder.onerror = session.recorder.ondataavailable = session.recorder.onstop = null;
      if (session.recorder.state !== 'inactive') {
        try { session.recorder.stop(); } catch { /* Tracks are still released below. */ }
      }
      session.finish({ message: 'The recording was closed.' });
    }
    this.#releaseSources();
  }

  #releaseSources() {
    const canvasStream = this.#canvasStream;
    this.#canvasStream = null;
    for (const track of canvasStream?.getTracks() || []) track.removeEventListener('ended', this.#onCanvasEnded);
    stopTracks(canvasStream);
    const stream = this.#stream;
    this.#stream = null;
    for (const track of stream?.getTracks() || []) track.removeEventListener('ended', this.#onTrackEnded);
    stopTracks(stream);
    if (this.#preview && this.#preview.srcObject === stream) this.#preview.srcObject = null;
    this.#preview = null;
    this.#muted = false;
  }
}
