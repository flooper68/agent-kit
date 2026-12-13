import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

function page(fixed) {
  return `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Configuration export</title><style>
 body{background:#f4f6fb;color:#142140;font:18px system-ui;margin:0;padding:7vw}section{background:white;border:1px solid #d5daeb;border-radius:20px;padding:32px;max-width:660px;margin:auto}button{background:#164fda;color:white;border:0;border-radius:10px;padding:14px 22px;font:inherit}output{display:block;color:#12654d;margin:24px 0}label{display:block;margin-bottom:32px}
 </style><section><small>AK / STUDIO</small><h1>Export configuration</h1><label><input type="checkbox"/> Custom finish</label><button>Export</button><output></output></section>
 <script>document.querySelector('button').onclick=()=>{document.querySelector('output').textContent=document.querySelector('input').checked&&${!fixed}?'Export failed':'Export ready'}<\/script>`;
}

export async function develop(dir, record, support = false) {
  const project = join(dir, 'checkout');
  mkdirSync(project);
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Agent Kit Fixture',
        '-c',
        'user.email=fixture@example.test',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      {
        cwd: project,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
        },
        encoding: 'utf8',
      }
    ).trim();
  git('init', '-q', '-b', 'develop');
  const file = join(project, 'index.html');
  writeFileSync(file, page(false));
  git('add', 'index.html');
  git('commit', '-qm', 'Initial fixture');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const ui = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await ui.route('**/*', (r) => r.abort());
    const check = async (html, step) => {
      await ui.setContent(html);
      await ui.getByRole('checkbox').check();
      await ui.getByRole('button').click();
      await ui.screenshot({ path: join(dir, step + '.png') });
      return ui.locator('output').innerText();
    };
    if (support) {
      const tickets = new Map();
      for (const event of ['report-1', 'report-1'])
        if (!tickets.has(event))
          tickets.set(event, { case: event, ticket: 'LOCAL-1' });
      assert.equal(tickets.size, 1);
      writeFileSync(
        join(dir, 'case.json'),
        JSON.stringify([...tickets.values()])
      );
      record('support', 'report.deduplicated', 'LOCAL-1');
    }
    assert.equal(
      await check(readFileSync(file, 'utf8'), 'reproduction'),
      'Export failed'
    );
    record('QA', 'browser.reproduced', 'mobile 390x844');
    git('checkout', '-qb', 'epic/export');
    git('checkout', '-qb', 'fix/custom-finish');
    writeFileSync(file, page(false) + '\n');
    git('commit', '-qam', 'First candidate');
    const first = git('rev-parse', 'HEAD');
    const pr = {
      id: 'LOCAL-PR1',
      base: 'epic/export',
      head: first,
      reviews: [],
    };
    record('developer', 'review.requested', first);
    writeFileSync(
      join(dir, 'checkpoint.json'),
      JSON.stringify({ head: first, state: 'sleeping' })
    );
    const review = async () => {
      const sha = git('rev-parse', 'HEAD');
      const verdict =
        (await check(
          git('show', sha + ':index.html'),
          'review-' + sha.slice(0, 7)
        )) === 'Export ready'
          ? 'approved'
          : 'changes requested';
      pr.reviews.push({ sha, verdict });
      record('reviewer', 'review.' + verdict.replace(' ', '-'), sha);
      return verdict;
    };
    assert.equal(await review(), 'changes requested');
    const saved = JSON.parse(
      readFileSync(join(dir, 'checkpoint.json'), 'utf8')
    );
    assert.equal(saved.head, first);
    assert.equal(saved.state, 'sleeping');
    record('developer', 'thread.resumed', saved.head);
    writeFileSync(file, page(true));
    git('commit', '-qam', 'Handle a custom finish');
    pr.head = git('rev-parse', 'HEAD');
    assert.equal(await review(), 'approved');
    assert.notEqual(pr.head, first);
    const approved = (sha) =>
      pr.reviews.some((r) => r.sha === sha && r.verdict === 'approved');
    assert.equal(approved(first), false);
    assert.ok(approved(pr.head));
    await ui.setViewportSize({ width: 1280, height: 720 });
    assert.equal(
      await check(git('show', pr.head + ':index.html'), 'desktop'),
      'Export ready'
    );
    writeFileSync(join(dir, 'pull-request.json'), JSON.stringify(pr, null, 2));
    git('checkout', '-q', pr.base);
    git('merge', '--ff-only', '-q', pr.head);
    assert.equal(git('rev-parse', 'HEAD'), pr.head);
    record('fixture PM', 'git.merged', pr.head);
    if (support) {
      const waitingFor = pr.head;
      const matched = [first, pr.head, pr.head].filter(
        (sha) => sha === waitingFor
      );
      const deployments = new Set(matched);
      assert.equal(deployments.size, 1);
      assert.equal(
        await check(git('show', waitingFor + ':index.html'), 'verification'),
        'Export ready'
      );
      record('QA', 'deployment.verified', waitingFor);
      writeFileSync(
        join(dir, 'reply-draft.txt'),
        'We verified the export with a custom finish. Reference LOCAL-1.\n'
      );
      record('support', 'draft.held', 'Owner approval required');
    }
  } finally {
    await browser.close();
  }
}
