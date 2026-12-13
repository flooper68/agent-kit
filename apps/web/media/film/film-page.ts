import { readFileSync } from 'node:fs';
import { FPS } from './film-recording.js';
import type { FilmSettings } from './film-settings.js';
import { type FilmTimeline, FRAME, VEIL_OUT } from './film-timeline.js';

/** What the page that draws the film needs besides the timeline. */
export interface FilmPageProps {
  readonly timeline: FilmTimeline;
  /** For each shot id, the folder of its frames (`0001.jpg`, …) and how many there are. */
  readonly frames: Readonly<
    Record<string, { readonly folder: string; readonly count: number }>
  >;
  /** The wordmark for the closing screen, as SVG markup, or null for none. */
  readonly logo: string | null;
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A `#RRGGBB` colour at an opacity, for the shadows and muted text drawn in the stage's ink. */
const withAlpha = (hex: string, alpha: number) => {
  const value = /^#?([0-9a-f]{6})$/i.exec(hex)?.[1];

  if (!value) {
    throw new Error(
      `The stage colour "${hex}" is not a six-digit hex colour such as #0B2341. The film's settings take colours in that form.`
    );
  }

  const channel = (from: number) => parseInt(value.slice(from, from + 2), 16);

  return `rgba(${channel(0)},${channel(2)},${channel(4)},${alpha})`;
};

const FONT = "'Geist',system-ui,sans-serif";

const style = ({ stage }: FilmSettings) => `
html,body{margin:0;width:${FRAME.width}px;height:${FRAME.height}px;overflow:hidden;background:${stage.wall};
  font-family:'Geist',system-ui,-apple-system,sans-serif;color:${stage.ink};-webkit-font-smoothing:antialiased}
#world{position:absolute;left:0;top:0;width:${FRAME.width}px;height:${FRAME.height}px;transform-origin:0 0;
  background:linear-gradient(180deg,${stage.top} 0%,${stage.wall} 62%,${stage.bottom} 100%)}
#screen{position:absolute;border-radius:14px;overflow:hidden;background:#fff;
  box-shadow:0 40px 90px ${withAlpha(stage.ink, 0.18)},0 0 0 1px ${withAlpha(stage.ink, 0.08)}}
#screen img{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
#pointer{position:absolute;left:0;top:0;width:30px;height:30px;transform-origin:4px 3px;display:none;
  filter:drop-shadow(0 2px 3px rgba(0,0,0,.25))}
#ring{position:absolute;left:0;top:0;width:120px;height:120px;margin:-60px 0 0 -60px;border-radius:50%;
  background:rgba(9,116,102,.30);border:3px solid rgba(9,116,102,.85);box-sizing:border-box;display:none}
#caption{position:absolute;left:36px;top:1008px;min-width:80px;padding:11px 16px;border-radius:10px;background:${stage.wall};
  font:500 26px/1 ${FONT};color:${withAlpha(stage.ink, 0.82)};white-space:nowrap}
#keys{position:absolute;right:36px;top:1004px;display:flex;gap:10px;opacity:0}
#keys kbd{min-width:26px;padding:10px 14px;border-radius:9px;background:#fff;text-align:center;
  font:600 24px/1 ${FONT};color:${stage.ink};
  box-shadow:0 0 0 1px ${withAlpha(stage.ink, 0.16)},0 3px 0 ${withAlpha(stage.ink, 0.16)}}
#veil{position:absolute;inset:0;background:${stage.wall};opacity:0}
.card{position:absolute;left:150px;right:150px;opacity:0}
.card .label{font:600 26px/1 ${FONT};letter-spacing:.1em;text-transform:uppercase;opacity:.55}
.card h1{margin:22px 0 0;font:600 118px/1.02 ${FONT};letter-spacing:-.035em}
.card h1 i{font-style:normal;opacity:.38;margin-right:.3em}
.card p{margin:30px 0 0;max-width:1300px;font:400 38px/1.3 ${FONT};opacity:.78}
.card ol{margin:54px 0 0;padding:0;list-style:none;font:500 32px/1.25 ${FONT}}
.card ol.columns{columns:2;column-gap:80px;max-width:1500px}
.card li{margin:0;padding-top:14px;break-inside:avoid}.card li i{display:inline-block;width:1.6em;font-style:normal;opacity:.4}
.card.closing{text-align:center}.card.closing svg{height:84px;width:auto;margin-top:70px}
.card.closing p{margin:34px auto 0}
.stills{display:flex;flex-wrap:wrap;justify-content:center;gap:28px;margin:0 auto}
.stills figure{margin:0}
.stills img{display:block;border-radius:10px;background:#fff;object-fit:cover;
  box-shadow:0 30px 70px ${withAlpha(stage.ink, 0.18)},0 0 0 1px ${withAlpha(stage.ink, 0.08)}}
.stills figcaption{margin-top:18px;font:600 24px/1.2 ${FONT}}
`;

/**
 * Runs in the page. `renderAt(seconds)` draws one frame as a pure function of the film's clock, so the renderer can ask
 * for any frame in any order: the camera, the shot's picture and cross-fade, the pointer and its click circle from the
 * take's logged path, the caption, and the title screens over the stage colour.
 */
const SCRIPT = `
const $ = selector => document.querySelector(selector)
const clamp01 = value => Math.max(0, Math.min(1, value))
const ease = value => { const x = clamp01(value); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2 }
const ramp = (time, from, length) => clamp01((time - from) / length)
const ratioOf = take => SCREENS[take].width / PAGES[take].width
const clipSeconds = shot => shot.clips.reduce((total, clip) => total + clip.to - clip.from, 0)
// The moment of the take a shot shows at a film time: its clips play end to end, and the last frame is held
const takeTimeOf = (shot, time) => {
  let left = Math.min(Math.max(0, time - shot.start), clipSeconds(shot))
  for (const clip of shot.clips) {
    if (left <= clip.to - clip.from) return clip.from + left
    left -= clip.to - clip.from
  }
  return shot.clips.at(-1).to
}
const inClips = (shot, takeTime) => shot.clips.some((clip, index) => takeTime >= clip.from - (index === 0 ? .05 : 0) && takeTime <= clip.to)
const KEY_NAMES = { Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Meta: '⌘', Control: 'Ctrl', ' ': 'Space', Backspace: '⌫' }
const keyName = key => KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key)

const poseBetween = (from, to, progress) => {
  if (Math.abs(from.scale - to.scale) < 1e-7) {
    return { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress, scale: from.scale }
  }
  // Zoom on a log scale about the point both framings share, so the frame's edges travel in one direction
  const scale = from.scale * Math.pow(to.scale / from.scale, progress)
  const fixedX = (from.x * from.scale - to.x * to.scale) / (from.scale - to.scale)
  const fixedY = (from.y * from.scale - to.y * to.scale) / (from.scale - to.scale)
  return { x: fixedX - (fixedX - from.x) * from.scale / scale, y: fixedY - (fixedY - from.y) * from.scale / scale, scale }
}

const poseAt = time => {
  // The whole page, which is also where a film without a first camera step starts
  let pose = { x: ${FRAME.width / 2}, y: ${FRAME.height / 2}, scale: 1 }
  for (const step of TIMELINE.camera) {
    if (step.at > time) break
    pose = step.kind === 'move' ? poseBetween(pose, step.pose, ease((time - step.at) / SETTINGS.camera.moveSeconds)) : step.pose
  }
  return pose
}

const frameFile = (shot, time) => {
  const frames = FRAMES[shot.id]
  const index = Math.min(frames.count, Math.max(1, Math.floor((time - shot.start) * FPS + 1e-6) + 1))
  return 'file://' + frames.folder + '/' + String(index).padStart(4, '0') + '.jpg'
}

const show = async (image, file) => {
  if (image.dataset.file !== file) {
    image.dataset.file = file
    image.src = file
    await image.decode().catch(() => {})
  }
}

const drawPointer = (shot, time) => {
  const pointer = $('#pointer'), ring = $('#ring')
  if (!shot || !shot.pointer || !SETTINGS.pointer) { pointer.style.display = 'none'; ring.style.display = 'none'; return }
  const log = TIMELINE.pointers[shot.take]
  const takeTime = takeTimeOf(shot, time)
  const screen = SCREENS[shot.take], RATIO = ratioOf(shot.take)
  let x = log.start[0], y = log.start[1]
  for (const move of log.moves) {
    if (takeTime >= move.t1) { x = move.x1; y = move.y1; continue }
    if (takeTime > move.t0) {
      const progress = (takeTime - move.t0) / (move.t1 - move.t0)
      const eased = progress < .5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2
      x = move.x0 + (move.x1 - move.x0) * eased; y = move.y0 + (move.y1 - move.y0) * eased
    }
    break
  }
  let dip = 1, ringOpacity = 0, ringScale = 0
  for (const press of log.presses) {
    const since = takeTime - press.t
    if (since >= 0 && since < .5 && inClips(shot, press.t)) {
      dip = since < .13 ? .84 : 1
      const progress = since / .5
      ringOpacity = 1 - progress * progress
      ringScale = .28 + .72 * (1 - Math.pow(1 - progress, 3))
      ring.style.left = (screen.x + press.x * RATIO) + 'px'; ring.style.top = (screen.y + press.y * RATIO) + 'px'
    }
  }
  pointer.style.display = 'block'
  pointer.style.left = (screen.x + x * RATIO - 4) + 'px'; pointer.style.top = (screen.y + y * RATIO - 3) + 'px'
  pointer.style.transform = 'scale(' + dip + ')'
  ring.style.display = ringOpacity > 0 ? 'block' : 'none'
  ring.style.opacity = ringOpacity; ring.style.transform = 'scale(' + ringScale + ')'
}

// The keys pressed in the last moments of the shot, as key caps: a shortcut reads with the sound off
const drawKeys = (shot, time) => {
  const element = $('#keys')
  if (!shot || !SETTINGS.keys) { element.style.opacity = 0; return }
  const takeTime = takeTimeOf(shot, time)
  const recent = TIMELINE.keys[shot.take].filter(press => takeTime >= press.t && takeTime - press.t < 1.6 && inClips(shot, press.t))
  const newest = recent.at(-1)
  if (!newest) { element.style.opacity = 0; return }
  const names = recent.flatMap(press => press.key.split('+')).map(keyName)
  if (element.dataset.keys !== names.join(' ')) {
    element.dataset.keys = names.join(' ')
    element.replaceChildren(...names.map(name => Object.assign(document.createElement('kbd'), { textContent: name })))
  }
  const since = takeTime - newest.t
  element.style.opacity = Math.min(ease(ramp(since, 0, .12)), 1 - ease(ramp(since, 1.3, .3)))
}

const drawCards = time => {
  let veil = 0
  TIMELINE.cards.forEach((card, index) => {
    const next = TIMELINE.cards[index + 1]
    const leadsToCard = next && Math.abs(next.start - card.end) < 1e-6
    const last = card.kind === 'closing'
    let cover = 0, text = 0
    if (time >= card.veilFrom && time < card.start) cover = ease(ramp(time, card.veilFrom, card.start - card.veilFrom))
    if (time >= card.start && (time < card.end || last)) {
      cover = 1
      const fadeOut = last ? 1 : 1 - ease(ramp(time, card.end - .25, .25))
      text = Math.min(ease(ramp(time, card.start, .3)), fadeOut)
    }
    if (!last && !leadsToCard && time >= card.end && time < card.end + VEIL_OUT) cover = 1 - ease(ramp(time, card.end, VEIL_OUT))
    veil = Math.max(veil, cover)
    const element = $('#card-' + index)
    element.style.opacity = text
    element.style.transform = 'translateY(' + Math.round((1 - text) * 18) + 'px)'
  })
  $('#veil').style.opacity = veil
  return veil
}

window.renderAt = async time => {
  const pose = poseAt(time)
  $('#world').style.transform = 'matrix(' + pose.scale + ',0,0,' + pose.scale + ',' + (${FRAME.width / 2} - pose.x * pose.scale) + ',' + (${FRAME.height / 2} - pose.y * pose.scale) + ')'
  const shots = TIMELINE.shots
  const index = shots.findIndex(shot => time >= shot.start && time < shot.end)
  const shot = index >= 0 ? shots[index] : (shots.filter(candidate => candidate.end <= time).at(-1) ?? shots[0])
  const front = $('#front'), back = $('#back')
  if (shot) {
    const screen = SCREENS[shot.take], element = $('#screen')
    element.style.left = screen.x + 'px'; element.style.top = screen.y + 'px'
    element.style.width = screen.width + 'px'; element.style.height = screen.height + 'px'
    await show(front, frameFile(shot, time))
    const previous = index > 0 ? shots[index - 1] : null
    const crossFade = SETTINGS.camera.crossFade
    if (previous && shot.fadeIn && time < shot.start + crossFade) {
      await show(back, frameFile(previous, previous.end))
      back.style.opacity = 1 - ease(ramp(time, shot.start, crossFade))
    } else {
      back.style.opacity = 0
    }
  }
  // Between a shot's end and the title screen that follows, its last frame is still in view under the rising veil
  const inView = index >= 0 || TIMELINE.cards.some(card => time >= card.veilFrom && time < card.start)
  drawPointer(inView ? shot : null, time)
  const veil = drawCards(time)
  const caption = $('#caption')
  caption.textContent = inView ? shot.caption : ''
  caption.style.opacity = inView && SETTINGS.captions ? 1 - veil : 0
  drawKeys(index >= 0 ? shot : null, time)
  $('#keys').style.opacity = $('#keys').style.opacity * (1 - veil)
}

// Title screens whose text or pictures do not fit the frame, which the renderer refuses to film
window.cardsThatOverflow = () => [...document.querySelectorAll('.card')].filter(card => {
  const box = card.getBoundingClientRect()
  const inside = [...card.querySelectorAll('h1, p, li, figcaption')].every(part => part.getBoundingClientRect().right <= ${FRAME.width} - 60)
  return box.bottom > ${FRAME.height} - 40 || box.top < 40 || !inside
}).map(card => card.dataset.name)
`;

/** How large the closing screen's pictures are and how many stand in a row, for this many sections. */
const stillsLayout = (count: number) => {
  if (count <= 4) {
    return { width: 372, perRow: count, top: 230 };
  }

  return count <= 8
    ? { width: 300, perRow: Math.ceil(count / 2), top: 96 }
    : { width: 220, perRow: 5, top: 60 };
};

/** The closing screen's pictures: the last frame of each section, under its name. */
const stillsHtml = (
  { timeline, frames }: FilmPageProps,
  titles: readonly string[]
) => {
  const { width, perRow } = stillsLayout(titles.length);
  const figures = titles
    .map((title, position) => {
      const last = timeline.shots
        .filter((shot) => shot.section === position + 1)
        .at(-1);
      const clip = last ? frames[last.id] : undefined;

      return clip
        ? `<figure style="width:${width}px"><img style="width:${width}px;height:${Math.round((width * 9) / 16)}px" src="file://${clip.folder}/${String(clip.count).padStart(4, '0')}.jpg"><figcaption>${escapeHtml(title)}</figcaption></figure>`
        : '';
    })
    .join('');

  return `<div class="stills" style="max-width:${perRow * width + (perRow - 1) * 28}px">${figures}</div>`;
};

const cardHtml = (
  card: FilmTimeline['cards'][number],
  index: number,
  props: FilmPageProps
) => {
  const { settings } = props.timeline;

  if (card.kind === 'closing') {
    const stills = settings.closingStills
      ? stillsHtml(props, card.sections)
      : '';
    const top = settings.closingStills
      ? stillsLayout(card.sections.length).top
      : 380;

    return `<div class="card closing" id="card-${index}" data-name="closing screen" style="top:${top}px">${stills}${props.logo ?? ''}<p>${escapeHtml(card.title)}</p></div>`;
  }

  if (card.kind === 'opening') {
    const list = card.sections
      .map(
        (title, position) =>
          `<li><i>${position + 1}</i>${escapeHtml(title)}</li>`
      )
      .join('');
    const label =
      settings.label === null
        ? ''
        : `<div class="label">${escapeHtml(settings.label)}</div>`;

    return `<div class="card" id="card-${index}" data-name="opening screen" style="top:${card.sections.length > 3 ? 150 : 210}px">${label}<h1>${escapeHtml(card.title)}</h1><p>${escapeHtml(card.info)}</p><ol${card.sections.length > 4 ? ' class="columns"' : ''}>${list}</ol></div>`;
  }

  return `<div class="card" id="card-${index}" data-name="title screen of section ${card.number}" style="top:380px"><h1><i>${card.number}</i>${escapeHtml(card.title)}</h1><p>${escapeHtml(card.info)}</p></div>`;
};

/**
 * The page that draws a film: the stage with the recorded page as a card on it, the pointer, the caption, the pressed
 * keys and the title screens. The renderer loads it once and calls `window.renderAt(seconds)` for every frame.
 */
export const createFilmPage = (props: FilmPageProps) => {
  const { timeline, frames } = props;

  return `<!doctype html><meta charset="utf-8">
<style>@font-face{font-family:"Geist";font-weight:400 700;src:url(data:font/woff2;base64,${readFileSync(new URL('../../../../packages/ui/src/fonts/Geist-Variable.woff2', import.meta.url)).toString('base64')}) format("woff2")}</style>
<style>${style(timeline.settings)}</style><body>
<div id="world"><div id="screen"><img id="front"><img id="back" style="opacity:0"></div>
<div id="ring"></div><div id="pointer"><svg width="30" height="30" viewBox="0 0 22 22"><path d="M3 2l15 7.2-6.3 2.1L9.4 18z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></div></div>
<div id="caption"></div><div id="keys"></div><div id="veil"></div>
${timeline.cards.map((card, index) => cardHtml(card, index, props)).join('\n')}
<script>
const TIMELINE = ${JSON.stringify(timeline).replaceAll('<', '\\u003c')}
const FRAMES = ${JSON.stringify(frames).replaceAll('<', '\\u003c')}
const SCREENS = TIMELINE.screens, PAGES = TIMELINE.pages, SETTINGS = TIMELINE.settings
const FPS = ${FPS}, VEIL_OUT = ${VEIL_OUT}
${SCRIPT}
</script>`;
};
