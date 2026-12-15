document.querySelector('.strip').hidden = false;
const preview = document.querySelector('#preview');
const motion = document.querySelector('#motion');
const voice = document.querySelector('#voice');
let track = document.querySelector('#preview-track');
function sound(on) {
  preview.muted = !on;
  preview.loop = !on && !reduced.matches;
  track.track.mode = on ? 'showing' : 'disabled';
  const action = on ? 'Mute preview' : 'Play with narration';
  voice.querySelector('span').textContent = action;
  voice.setAttribute('aria-label', action);
  voice.title = action;
  voice.classList.toggle('audible', on);
}
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const buttons = document.querySelectorAll('[data-clip]');
const posters = {
  projects: 'project',
  program: 'switch',
  machine: 'machines',
};
let selected = 'projects';
let visible = false;
let animate = !reduced.matches && !navigator.connection?.saveData;
let watching = false;

function appearance() {
  const dark = document.documentElement.dataset.theme === 'dark';
  preview.poster =
    '/media/' + posters[selected] + (dark ? '-dark' : '') + '.webp';
  for (const image of document.querySelectorAll('[data-dark]')) {
    image.src = dark
      ? image.dataset.dark
      : image.dataset.dark.replace('-dark.webp', '.webp');
    image.parentElement.href = image.src;
  }
}
new MutationObserver(appearance).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['data-theme'],
});
appearance();

function endNarration() {
  if (preview.muted) return;
  animate = false;
  preview.pause();
  sound(false);
}

// On short screens the controls can be visible above the fold while
// the picture is below it. Start within the original click gesture.
function revealPreview() {
  const box = preview.getBoundingClientRect();
  if (box.top >= innerHeight || box.bottom <= 0)
    preview.scrollIntoView({ block: 'center' });
  visible = true;
}

function playback() {
  const play = animate && visible && !document.hidden && !watching;
  if (!play) {
    preview.pause();
    if (!visible || document.hidden || watching) endNarration();
    return;
  }
  const url = '/media/' + selected + '-loop.mp4';
  if (preview.getAttribute('src') !== url) preview.src = url;
  preview.play().catch((error) => {
    if (error.name !== 'AbortError') {
      animate = false;
      sound(false);
      showState();
    }
  });
}
function showState() {
  motion.textContent = preview.paused ? '▶' : 'Ⅱ';
  motion.setAttribute(
    'aria-label',
    preview.paused ? 'Play preview' : 'Pause preview'
  );
}
preview.onplay = preview.onpause = showState;
// Autoplay and looping stay silent. Narration starts at the beginning
// on request and plays once. Do not follow a reader down the page.
voice.onclick = () => {
  if (!preview.muted) return sound(false);
  for (const player of document.querySelectorAll('.players video'))
    player.pause();
  watching = false;
  revealPreview();
  animate = true;
  sound(true);
  preview.currentTime = 0;
  playback();
};
preview.onended = () => {
  animate = false;
  sound(false);
  showState();
};
motion.onclick = () => {
  animate = preview.paused;
  if (animate) revealPreview();
  playback();
};
sound(false);
reduced.onchange = () => {
  sound(false);
  animate = !reduced.matches && !navigator.connection?.saveData;
  playback();
};
document.addEventListener('visibilitychange', playback);
new IntersectionObserver((entries) => {
  visible = entries[0].isIntersecting;
  playback();
}).observe(preview);
for (const button of buttons) {
  button.onclick = () => {
    if (button.dataset.clip === selected) return;
    selected = button.dataset.clip;
    endNarration();
    // A reused track can keep the previous clip’s cues after a source change.
    const next = track.cloneNode();
    next.src = '/media/' + selected + '-loop.vtt';
    track.replaceWith(next);
    track = next;
    document.querySelector('#preview-transcript').href =
      '/media/' + selected + '-loop.txt';
    for (const other of buttons)
      other.setAttribute('aria-pressed', String(other === button));
    document.querySelector('#description').textContent = button.dataset.summary;
    preview.removeAttribute('src');
    preview.load();
    appearance();
    playback();
  };
}

const players = document.querySelectorAll('[data-player]');
// Some static servers respond to a range request with the entire MP4.
// In that case, let the browser seek in the downloaded file locally.
function prepare(player) {
  const video = player.querySelector('video');
  const url = video.src;
  const cover = document.createElement('button');
  cover.className = 'cover';
  cover.setAttribute('aria-label', 'Play ' + video.getAttribute('aria-label'));
  cover.textContent = '▶';
  video.controls = false;
  video.after(cover);
  let download;
  let local;
  cover.onclick = async () => {
    download = new AbortController();
    const { signal } = download;
    cover.disabled = true;
    cover.textContent = 'Loading…';
    try {
      const response = await fetch(url, {
        headers: { Range: 'bytes=0-0' },
        signal,
      });
      if (response.status === 200) {
        const file = await response.blob();
        if (signal.aborted) return;
        local = URL.createObjectURL(file);
        video.src = local;
      } else {
        await response.body?.cancel();
      }
    } catch {
      // Fall back to the native player or the download link.
    }
    if (signal.aborted) return;
    cover.hidden = true;
    video.controls = true;
    video.play().catch(() => {
      // If the browser needs another user gesture, controls are available.
    });
  };
  video.onplay = () => {
    watching = true;
    playback();
  };
  video.onpause = () => {
    watching = false;
    playback();
  };
  return () => {
    if (!download) return;
    download.abort();
    download = undefined;
    video.pause();
    video.src = url;
    if (local) URL.revokeObjectURL(local);
    local = undefined;
    video.controls = cover.hidden = cover.disabled = false;
    cover.textContent = '▶';
  };
}
const reset = new Map(
  Array.from(players, (player) => [player, prepare(player)])
);
function choose() {
  const hash = location.hash.slice(1);
  const id = Array.from(players).some((p) => p.dataset.player === hash)
    ? hash
    : 'projects';
  for (const item of players) {
    const active = item.dataset.player === id;
    const link = document.getElementById(item.dataset.player);
    if (active) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
    item.hidden = !active;
    if (!active) reset.get(item)();
  }
  if (id === hash)
    document.querySelector('.films').scrollIntoView({ block: 'start' });
}
window.addEventListener('hashchange', choose);
choose();
const copy = document.querySelector('.shell button');
let timer;
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(
      document.querySelector('.shell code').textContent
    );
    copy.textContent = 'Copied';
  } catch {
    copy.textContent = 'Select the command to copy';
  }
  clearTimeout(timer);
  timer = setTimeout(() => (copy.textContent = 'Copy'), 2000);
};
