import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../..', import.meta.url));
export async function video(dir, record) {
  const key = createHash('sha256')
    .update(readFileSync(join(root, 'platform/fixtures/render.py')))
    .update(readFileSync(join(root, 'apps/web/scripts/product-shot.py')))
    .digest('hex')
    .slice(0, 16);
  const frames = resolve(root, 'tmp/ak-lab/marketing-' + key);
  const blender = '/Applications/Blender.app/Contents/MacOS/Blender';
  if (!existsSync(blender))
    throw new Error('No approved Blender installation on this host.');
  mkdirSync(frames, { recursive: true });
  const run = (cmd, args, extras = {}) =>
    execFileSync(cmd, args, {
      cwd: dir,
      timeout: 180000,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        ...extras,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const render = (last) =>
    run(
      blender,
      [
        '--background',
        '--factory-startup',
        '--threads',
        '4',
        '--python-exit-code',
        '1',
        '--python',
        join(root, 'platform/fixtures/render.py'),
      ],
      { AK_FRAMES: frames, AK_LAST: String(last) }
    );
  render(12);
  const resumed = render(60);
  const reused = Number(resumed.match(/verified 60 reused (\d+)/)?.[1]);
  assert.ok(reused >= 12);
  const evidence = JSON.parse(
    readFileSync(join(frames, 'render.json'), 'utf8')
  );
  assert.equal(evidence.identity.backend, 'METAL');
  for (let i = 1; i <= 60; i++) {
    const frame = readFileSync(
      join(frames, 'shot-' + String(i).padStart(4, '0') + '.png')
    );
    assert.equal(
      evidence.frames[i],
      createHash('sha256').update(frame).digest('hex')
    );
  }
  writeFileSync(join(dir, 'render.json'), JSON.stringify(evidence, null, 2));
  record(
    'Blender',
    'render.verified',
    evidence.identity.device +
      ' · Blender ' +
      evidence.identity.blender +
      ' · ' +
      reused +
      ' frames reused'
  );
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 720 },
    });
    await page.route('**/*', (r) => r.abort());
    await page.setContent(
      `<body style="margin:0;background:#f3f5f9;font:26px system-ui;color:#0c1323;display:grid;place-items:center"><main style="width:960px"><b style="color:#185bdd;font-size:19px;letter-spacing:3px">AGENT KIT  /  LOCAL FIXTURE</b><h1 style="font-size:76px;margin:32px 0;letter-spacing:-4px">Video Maker</h1><section style="border:1px solid #d5dae4;background:white;padding:38px;border-radius:20px"><div style="display:flex;justify-content:space-between"><strong>Office GPU</strong><span style="color:#166849">Ready for review</span></div><p>Blender · 60 verified frames</p><div style="height:12px;border-radius:6px;background:#1a61ff"></div></section><p style="font-size:21px;color:#565c6a">Publication requires owner approval.</p></main>`
    );
    await page.screenshot({ path: join(dir, 'review.png') });
  } finally {
    await browser.close();
  }
  const lines = [
    'Meet Agent Kit.',
    'Your GPU turns a scene into a film.',
    'Review the cut before publishing.',
  ];
  run('/usr/bin/say', ['-r', '158', '-o', 'voice.aiff', lines.join(' ')]);
  const voice = Number(
    run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      'voice.aiff',
    ])
  );
  const total = Math.max(9, Math.ceil(voice) + 1);
  writeFileSync(
    join(dir, 'captions.srt'),
    lines
      .map((line, i) => {
        const a = [0, 1.55, 5],
          b = [1.55, 5, total];
        const stamp = (t) =>
          '00:00:' + String(t.toFixed(3)).padStart(6, '0').replace('.', ',');
        return (
          i +
          1 +
          '\n' +
          stamp(a[i]) +
          ' --> ' +
          stamp(b[i]) +
          '\n' +
          line +
          '\n'
        );
      })
      .join('\n')
  );
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x101725:s=1280x720:r=24:d=5',
    '-framerate',
    '12',
    '-start_number',
    '1',
    '-i',
    join(frames, 'shot-%04d.png'),
    '-loop',
    '1',
    '-t',
    String(total - 5),
    '-i',
    'review.png',
    '-i',
    'voice.aiff',
    '-i',
    'captions.srt',
    '-filter_complex',
    '[1:v]scale=1280:640,format=rgba[product];[0:v][product]overlay=(W-w)/2:(H-h)/2:eof_action=repeat,setsar=1,format=yuv420p,fps=24[a];[2:v]fps=24,setsar=1,format=yuv420p[b];[a][b]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    '-map',
    '3:a',
    '-map',
    '4:s',
    '-c:v',
    'libx264',
    '-threads',
    '4',
    '-pix_fmt',
    'yuv420p',
    '-af',
    'apad',
    '-c:a',
    'aac',
    '-c:s',
    'mov_text',
    '-metadata:s:s:0',
    'language=eng',
    '-disposition:s:0',
    'default',
    '-t',
    String(total),
    '-movflags',
    '+faststart',
    'review.mp4',
  ]);
  const check = JSON.parse(
    run('ffprobe', [
      '-v',
      'error',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      'review.mp4',
    ])
  );
  assert.deepEqual(
    check.streams.map((s) => s.codec_type),
    ['video', 'audio', 'subtitle']
  );
  assert.ok(Math.abs(total - Number(check.format.duration)) < 0.2);
  run('ffmpeg', [
    '-v',
    'error',
    '-xerror',
    '-i',
    'review.mp4',
    '-f',
    'null',
    '-',
  ]);
  record(
    'Video Maker',
    'cut.verified',
    total + 's · H.264 + AAC + English captions · local speech'
  );
  record('Owner', 'publish.held', 'Review required');
}
