import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { nativeArgs, profileFor } from './session.mjs';
test('only dedicated implementation turns request a writable worktree', () => {
  const command = nativeArgs('Codex', null, false, {
    model: 'fixture',
    effort: 'medium',
  });
  assert.ok(
    command.includes('workspace-write') && !command.includes('shell_tool')
  );
  assert.ok(nativeArgs('Codex', null).includes('read-only'));
  assert.ok(nativeArgs('Codex', null).includes('shell_tool'));
  assert.throws(() => profileFor('/tmp', '../outside'));
  assert.equal(
    profileFor('/tmp', 'demo-personal').codexHome,
    '/tmp/providers/demo-personal/codex'
  );
});
test('isolated Git remote and fake native adapters implement, resume for a fix and verify without a third model run', () => {
  const home = mkdtempSync(join(tmpdir(), 'ak-git-fixture-'));
  try {
    const project = join(home, 'source'),
      bin = join(home, 'bin'),
      remote = join(home, 'remote.git');
    mkdirSync(project);
    mkdirSync(bin);
    const run = (cmd, args) =>
      execFileSync(cmd, args, {
        cwd: project,
        env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    const git = (...args) => run('git', args);
    git('init', '-b', 'main');
    git('config', 'user.name', 'Local fixture');
    git('config', 'user.email', 'fixture@example.test');
    writeFileSync(join(project, 'count.txt'), '0');
    git('add', 'count.txt');
    git('commit', '-m', 'Initial');
    git('init', '--bare', remote);
    git('remote', 'add', 'origin', remote);
    git('push', 'origin', 'main');
    const realGit = run('which', ['git']),
      session = randomUUID(),
      thread = randomUUID();
    const script = (name, body) =>
      writeFileSync(join(bin, name), '#!' + process.execPath + '\n' + body, {
        mode: 0o700,
      });
    script(
      'git',
      `const args=process.argv.slice(2);
 if(args.includes('get-url'))console.log('https://github.com/demo/fixture.git');
 else process.stdout.write(require('node:child_process').execFileSync(${JSON.stringify(realGit)},args,{stdio:['ignore','pipe','pipe']}));`
    );
    script(
      'gh',
      `const branch='codex/ak-${thread}';
 if(process.argv[3]==='create')console.log('https://github.com/demo/fixture/pull/42');
 else console.log(JSON.stringify({state:'OPEN',baseRefName:'main',headRefName:branch,headRefOid:require('node:child_process').execFileSync(${JSON.stringify(realGit)},['rev-parse',branch],{encoding:'utf8'}).trim()}));`
    );
    script(
      'codex',
      `const fs=require('node:fs'),args=process.argv.slice(2);
 if(process.env.CODEX_HOME!==process.env.HOME+'/.agent-kit/providers/work/codex')process.exit(1);
 if(args.includes('login')){console.log('Logged in using ChatGPT');process.exit(0);}
 fs.readFileSync(0,'utf8');
 const step=Number(fs.readFileSync('count.txt','utf8'))+1;
 if((step===2)!==args.includes('${session}')||step>2||!args.includes('workspace-write'))process.exit(1);
 fs.writeFileSync('count.txt',String(step));
 for(const item of [{type:'thread.started',thread_id:'${session}'},{type:'item.completed',item:{type:'agent_message',text:'Done'}},{type:'turn.completed',usage:{input_tokens:2,output_tokens:1}}])console.log(JSON.stringify(item));`
    );
    const driver = `import {registerLocal,runImplementation} from ${JSON.stringify(new URL('./workspace.mjs', import.meta.url).href)};
 const dir=process.env.HOME+'/.agent-kit';
 const spec=await registerLocal(dir,async()=>{},['Demo',process.cwd(),'work','medium','-',process.execPath,'-e','if(Number(require("fs").readFileSync("count.txt","utf8"))<1)process.exit(1)']);
 const w={...spec,phase:'implement',round:1,branch:'codex/ak-${thread}'};
 const job={thread_id:'${thread}',harness:'Codex',body:'Implement',profile:'work',connectors:'[]',workflow:w};
 const turn=()=>runImplementation(dir,job,async()=>true);
 const first=await turn();
 Object.assign(w,first.review,{round:2});
 const second=await turn();
 Object.assign(w,second.review,{phase:'verify'});
 const last=await turn();
 console.log(JSON.stringify({first:first.review.head,second:second.review.head,final:last.review.head,cost:last.input}));`;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', driver],
      {
        cwd: project,
        encoding: 'utf8',
        env: {
          HOME: home,
          PATH: bin + ':' + process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
        },
      }
    );
    const result = JSON.parse(output);
    assert.notEqual(result.first, result.second);
    assert.equal(result.second, result.final);
    assert.equal(result.cost, 0);
    assert.equal(readFileSync(join(project, 'count.txt'), 'utf8'), '0');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('show', 'codex/ak-' + thread + ':count.txt'), '2');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
