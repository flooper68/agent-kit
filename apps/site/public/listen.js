// Read the current article in the browser. The recorded films have their own audio.
(() => {
  const synth = window.speechSynthesis;
  const reader = document.querySelector('[data-reader]');
  if (!reader || !synth || !window.SpeechSynthesisUtterance) return;

  const start = reader.querySelector('button');
  const stop = document.createElement('button');
  stop.textContent = 'Stop';
  stop.hidden = true;
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  reader.append(stop, status);
  reader.hidden = false;
  const label = start.textContent.trim();
  let active;
  let localVoice;
  let queue = [];
  let index = 0;
  let paused = false;

  function passages() {
    // Collect only visible prose. Skip UI labels, copy buttons and inactive panels.
    const blocks = document.querySelectorAll(
      'main h1, main h2, main h3, main p, main li, main tr, main pre'
    );
    const text = [];
    for (const element of blocks) {
      if (!element.getClientRects().length || element.closest('[hidden]'))
        continue;
      if (element.matches('li p, li li, tr p')) continue;
      let value = element.getAttribute('aria-label') || element.innerText;
      if (element.tagName === 'TR') {
        value = Array.from(element.cells, (cell) => cell.innerText).join('. ');
      }
      // Short utterances avoid long continuous speech timing out in some engines.
      const words = value.trim().split(/\s+/);
      let line = '';
      for (const word of words) {
        if (line && line.length + word.length > 170) {
          text.push(line);
          line = '';
        }
        line = line ? line + ' ' + word : word;
      }
      if (line) text.push(line);
    }
    return text;
  }

  function finish() {
    const speaking = active;
    active = undefined;
    if (speaking) synth.cancel();
    if (paused) synth.resume();
    paused = false;
    queue = [];
    start.textContent = label;
    stop.hidden = true;
  }

  function speak() {
    if (index >= queue.length) return finish();
    const line = new SpeechSynthesisUtterance(queue[index]);
    line.lang = document.documentElement.lang;
    if (localVoice) line.voice = localVoice;
    active = line;
    line.onend = () => {
      if (active !== line) return;
      index++;
      speak();
    };
    line.onerror = () => {
      if (active !== line) return;
      finish();
      status.textContent =
        'Reading unavailable. Check your browser’s English voices.';
    };
    start.textContent = 'Pause reading';
    stop.hidden = false;
    synth.speak(line);
  }

  start.onclick = () => {
    status.textContent = '';
    if (!active) {
      for (const video of document.querySelectorAll('video')) {
        if (!video.muted) video.pause();
      }
      localVoice = synth
        .getVoices()
        .find((voice) => voice.localService && /^en(?:-|$)/i.test(voice.lang));
      queue = passages();
      index = 0;
      speak();
    } else if (paused) {
      paused = false;
      start.textContent = 'Pause reading';
      synth.resume();
    } else {
      paused = true;
      start.textContent = 'Resume reading';
      synth.pause();
    }
  };
  stop.onclick = () => {
    finish();
    start.focus();
  };
  document.addEventListener(
    'play',
    (event) => {
      if (event.target instanceof HTMLMediaElement && !event.target.muted)
        finish();
    },
    true
  );
  document.addEventListener(
    'volumechange',
    (event) => {
      if (event.target instanceof HTMLMediaElement && !event.target.muted)
        finish();
    },
    true
  );
  window.addEventListener('pagehide', finish);
})();
