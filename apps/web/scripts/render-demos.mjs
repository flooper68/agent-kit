/* global window, document, FontFace, Image */
import process from 'node:process';
import { Buffer } from 'node:buffer';
import console from 'node:console';
// Run from the repository root. See docs/workflow-demos.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as icons from 'lucide-react';

const cases = JSON.parse(
  readFileSync('apps/web/src/components/landing/scenarios.json', 'utf8')
);
const media = 'apps/web/public/demos/';
const fps = 12;
const framesPerStep = fps * 5;
const uri = (path, type) =>
  'data:' + type + ';base64,' + readFileSync(path).toString('base64');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const page = await browser.newPage();
  const images = Object.fromEntries(
    cases.flatMap((c) =>
      c.steps.map(([name]) => {
        const svg = renderToStaticMarkup(
          React.createElement(icons[name], {
            size: 128,
            color: '#121923',
            strokeWidth: 1.75,
          })
        );
        return [
          name,
          'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
        ];
      })
    )
  );
  await page.evaluate(
    async ({ images, font, mono }) => {
      const read = async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img;
      };
      const assets = {};
      for (const [name, src] of Object.entries(images))
        assets[name] = await read(src);
      for (const [name, src] of [
        ['Geist', font],
        ['Mono', mono],
      ])
        document.fonts.add(
          await new FontFace(name, 'url(' + src + ')', {
            weight: '100 900',
          }).load()
        );
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const c = canvas.getContext('2d', { alpha: false });
      function text(
        s,
        x,
        y,
        size,
        color = '#fff',
        weight = 500,
        family = 'Geist',
        align = 'left'
      ) {
        c.fillStyle = color;
        c.font = weight + ' ' + size + 'px ' + family;
        c.textAlign = align;
        c.fillText(s, x, y);
      }
      function rect(x, y, w, h, r, fill, line) {
        c.beginPath();
        c.roundRect(x, y, w, h, r);
        c.fillStyle = fill;
        c.fill();
        if (line) {
          c.strokeStyle = line;
          c.lineWidth = 1;
          c.stroke();
        }
      }
      function glow(x, y, r, col) {
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, col);
        g.addColorStop(1, col.slice(0, 7) + '00');
        c.fillStyle = g;
        c.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
      const coords = [
        [150, 310],
        [395, 215],
        [640, 310],
        [885, 215],
        [1130, 310],
      ];
      function node(x, y, icon, color, lit) {
        c.save();
        c.translate(x, y);
        glow(0, 24, 164, color + (lit ? '68' : '15'));
        c.transform(0.83, 0.43, -0.83, 0.43, 0, 0);
        rect(-75, -37, 150, 150, 24, '#02040ba8');
        for (let j = 25; j >= 0; j--) {
          const top = j === 0;
          const g = c.createLinearGradient(-68, 40, 52, -76);
          g.addColorStop(0, top ? '#e1e6f0' : '#48505d');
          g.addColorStop(0.5, top ? '#ffffff' : '#252c3b');
          g.addColorStop(1, top ? '#f2f5fc' : '#414b61');
          c.save();
          c.translate(j, j);
          const stripe = j >= 15 && j <= 18;
          rect(
            -64,
            -64,
            128,
            128,
            21,
            stripe ? (lit ? color : '#6e7c91') : g,
            top ? '#fff' : null
          );
          c.restore();
        }
        c.drawImage(assets[icon], -34, -34, 68, 68);
        c.restore();
      }
      window.draw = async ({ story, frame, framesPerStep, shot }) => {
        const poster = frame === -1;
        const t = poster ? 2.45 : frame / framesPerStep;
        const index = Math.floor(t),
          phase = t - index,
          col = story.color;
        c.fillStyle = '#080b12';
        c.fillRect(0, 0, 1280, 720);
        glow(640, 245, 700, col + '20');
        for (let x = -1440; x <= 1800; x += 64) {
          for (const slope of [-0.47, 0.47]) {
            c.beginPath();
            c.moveTo(x, 0);
            c.lineTo(x + 720 / slope, 720);
            c.lineWidth = 0.85;
            c.strokeStyle = '#b9cdf910';
            c.stroke();
          }
        }
        const fade = c.createLinearGradient(0, 0, 0, 720);
        for (const [p, a] of [
          [0, 'ed'],
          [0.25, '00'],
          [0.5, '00'],
          [0.73, 'ff'],
          [1, 'ff'],
        ])
          fade.addColorStop(p, '#080b12' + a);
        c.fillStyle = fade;
        c.fillRect(0, 0, 1280, 720);
        text(story.title, 48, 68, 32, '#fff', 600);
        text('SIMULATED RUN', 1232, 63, 18, col, 500, 'Mono', 'right');
        if (shot) {
          const image = await read(shot);
          glow(640, 272, 312, col + '35');
          c.drawImage(image, 240, 83, 800, 400);
          text(
            'BLENDER    /    FRAME ' +
              String((frame % framesPerStep) + 1).padStart(3, '0'),
            640,
            491,
            18,
            col,
            500,
            'Mono',
            'center'
          );
        } else {
          for (let i = 0; i < 4; i++) {
            const [x, y] = coords[i],
              [u, v] = coords[i + 1];
            c.beginPath();
            c.moveTo(x, y + 24);
            c.lineTo(u, v + 24);
            c.lineWidth = 4;
            c.strokeStyle = poster || i <= index ? col : '#435067';
            c.shadowBlur = 14;
            c.shadowColor = col;
            c.stroke();
            c.shadowBlur = 0;
            const frac = (t * 2 + i * 0.45) % 1;
            const ax = x + (u - x) * frac,
              ay = y + (v - y) * frac + 24;
            if (poster || i === index) {
              glow(ax, ay, 23, col);
              rect(ax - 4, ay - 4, 8, 8, 4, '#fff');
            }
          }
          coords.forEach(([x, y], i) => {
            const active = poster || i === index;
            const lift = poster
              ? 0
              : active
                ? 10 + Math.sin(phase * Math.PI * 2) * 6
                : 0;
            node(x, y - lift, story.steps[i][0], col, active);
            text(
              story.steps[i][1],
              x,
              y + 132,
              23,
              active ? '#fff' : '#9da9ba',
              500,
              'Geist',
              'center'
            );
            rect(x - 17, y + 151, 34, 3, 2, active ? col : '#445164');
          });
        }
        if (!poster) {
          const [, , title, description] = story.steps[index];
          const dy = 12 * Math.max(0, 1 - phase * 8);
          text('0' + (index + 1) + ' / 05', 48, 549 + dy, 21, col, 500, 'Mono');
          text(title, 191, 550 + dy, 34, '#fff', 600);
          const words = description.split(' ');
          let line = '',
            y = 596;
          for (const word of words) {
            c.font = '400 25px Geist';
            if (c.measureText(line + ' ' + word).width > 1010) {
              text(line, 191, y, 25, '#c7cfde', 400);
              line = '';
              y += 34;
            }
            line += (line ? ' ' : '') + word;
          }
          text(line, 191, y, 25, '#c7cfde', 400);
          rect(48, 677, 1184, 4, 2, '#303a46');
          rect(48, 677, (1184 * (frame + 1)) / (framesPerStep * 5), 4, 2, col);
        }
        return canvas.toDataURL('image/jpeg', 0.965).split(',')[1];
      };
    },
    {
      images,
      font: uri('packages/ui/src/fonts/Geist-Variable.woff2', 'font/woff2'),
      mono: uri('packages/ui/src/fonts/GeistMono-Variable.woff2', 'font/woff2'),
    }
  );
  for (const story of cases) {
    if (process.argv[2] && process.argv[2] !== story.id) continue;
    const draw = async (frame) => {
      const shot =
        story.id === 'marketing' && Math.floor(frame / framesPerStep) === 2
          ? uri(
              'tmp/ak-product/shot-' +
                String((frame % framesPerStep) + 1).padStart(4, '0') +
                '.png',
              'image/png'
            )
          : null;
      return Buffer.from(
        await page.evaluate((data) => window.draw(data), {
          story,
          frame,
          framesPerStep,
          shot,
        }),
        'base64'
      );
    };
    writeFileSync(media + story.id + '.jpg', await draw(-1));
    const encoder = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        '-framerate',
        String(fps),
        '-i',
        'pipe:0',
        '-c:v',
        'libx264',
        '-threads',
        '4',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '17',
        '-movflags',
        '+faststart',
        media + story.id + '.mp4',
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] }
    );
    const done = once(encoder, 'close');
    for (let i = 0; i < story.steps.length * framesPerStep; i++) {
      if (!encoder.stdin.write(await draw(i)))
        await once(encoder.stdin, 'drain');
    }
    encoder.stdin.end();
    if ((await done)[0] !== 0)
      throw new Error('Encoding failed for ' + story.id);
    console.log('Rendered', story.id);
  }
} finally {
  await browser.close();
}
