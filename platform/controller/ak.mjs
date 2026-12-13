import { nativeTurn } from './session.mjs';
import { createInterface } from 'node:readline/promises';
import {
  localProvider,
  registerLocal,
  localWorkspace,
  runImplementation,
} from './workspace.mjs';
import { call, dir, origin, test, publicKey, device } from './device.mjs';
const [action, message] = process.argv.slice(2);
const list = () => call({ action: 'list', workflowVersion: 1 });
if (action === 'provider') {
  localProvider(dir, message, process.argv[4], process.argv[5]);
} else if (action === 'workspace') {
  console.log(
    JSON.stringify(await registerLocal(dir, call, process.argv.slice(3)))
  );
} else if (action === 'watch') {
  const only = process.argv.includes('--workflows-only');
  const match = process.argv.indexOf('--thread');
  const target = match >= 0 ? process.argv[match + 1] : null;
  if (match >= 0 && !target) throw Error('Provide a thread ID');
  if (!process.stdin.isTTY) throw new Error('Foreground terminal required');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const displayed = new Set();
  console.log(
    'Watching assigned work. Trusted review workflows start automatically. Ctrl+C to stop.'
  );
  while (true) {
    const { jobs } = await list();
    for (const job of jobs) {
      if ((only && !job.workflow) || (target && target !== job.thread_id))
        continue;
      if (job.workflow) {
        try {
          localWorkspace(dir, job);
        } catch {
          continue;
        }
      }
      if (displayed.has(job.id)) continue;
      displayed.add(job.id);
      if (!/^[a-f0-9-]{32,36}$/i.test(job.id)) continue;
      const proc = spawnSync(
        process.execPath,
        [fileURLToPath(import.meta.url), 'run', job.id],
        { stdio: 'inherit' }
      );
      if (proc.signal === 'SIGINT') process.exit(0);
      if (proc.status !== 0) console.log('Job left for manual inspection.');
    }
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
} else if (action === 'probe') {
  const { capabilities } = await import('./probe.mjs');
  const summary = capabilities();
  await call({ action: 'probe', ...summary });
  console.log(JSON.stringify(summary));
} else if (action === 'init') {
  console.log(
    JSON.stringify({ device, publicKey, approval: origin + '/machines' })
  );
} else if (action === 'list' || action === 'run') {
  const { jobs } = await list();
  if (action === 'list') {
    console.log(
      JSON.stringify(
        jobs.map(({ id, title, harness, spent }) => ({
          id,
          title,
          harness,
          spent,
        })),
        null,
        2
      )
    );
  } else {
    const candidate = jobs.find((j) => j.id === message);
    if (!candidate) throw new Error('Message unavailable');
    if (!candidate.workflow) console.error(JSON.stringify(candidate, null, 2));
    else
      console.error(
        'Assigned workflow',
        candidate.thread_id,
        candidate.workflow.phase,
        candidate.workflow.round
      );
    if (candidate.chat_tools)
      console.error(
        'This Chat turn can create cloud environments and run up to three isolated setup tests, using Cloudflare compute.'
      );
    const manual = candidate.harness === 'Manual';
    if (
      !manual &&
      !['Codex', 'Claude Code', 'Pi', 'Antigravity'].includes(candidate.harness)
    )
      throw new Error('No approved adapter.');
    if (['Pi', 'Antigravity'].includes(candidate.harness)) {
      if (process.env.AK_OPTIONAL_RUNTIME !== candidate.harness)
        throw new Error('Select this optional native runtime locally first.');
      console.error(
        'This optional provider uses its own tool and billing policy. Confirm only on a trusted host with the intended account.'
      );
    }
    const testAck = test && manual && process.argv[4] === '--approve-local-ack';
    if (candidate.workflow) localWorkspace(dir, candidate);
    if (!testAck && !candidate.workflow) {
      if (!process.stdin.isTTY)
        throw new Error('A foreground terminal is required');
      const prompt = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      const accepted = await prompt.question(
        manual
          ? 'Type ACK to acknowledge this message: '
          : 'One subscription turn. Usage is reported after the call. Type RUN to approve: '
      );
      prompt.close();
      if (accepted !== (manual ? 'ACK' : 'RUN'))
        throw new Error('Cancelled before claiming');
    }
    const { job } = await call({
      action: 'claim',
      message,
      workflowVersion: 1,
      environment: candidate.workflow?.environment,
    });
    let result;
    try {
      if (
        JSON.stringify(job.workflow) !== JSON.stringify(candidate.workflow) ||
        job.body !== candidate.body ||
        job.harness !== candidate.harness ||
        job.profile !== candidate.profile ||
        job.revision !== candidate.revision ||
        job.instructions !== candidate.instructions ||
        job.chat_tools !== candidate.chat_tools ||
        job.connectors !== candidate.connectors ||
        job.id !== message ||
        job.thread_id !== candidate.thread_id
      )
        throw new Error('Job changed');
      const progress = async (sequence, body) => {
        const receipt = await call({
          action: 'progress',
          message,
          sequence,
          body,
        });
        return receipt.state === 'claimed' && !receipt.stop;
      };
      result = job.workflow
        ? await runImplementation(dir, job, progress)
        : manual
          ? {
              body: 'Acknowledged by the paired controller.',
              input: 0,
              output: 0,
              cached: 0,
            }
          : await nativeTurn({
              dir,
              job,
              progress,
            });
    } catch (error) {
      await call({ action: 'fail', message, reason: error.reason });
      throw error;
    }
    const receipt = await call({
      action: 'complete',
      message,
      ...result,
      body: result.body.slice(0, 8000),
    });
    console.log(
      JSON.stringify({
        id: message,
        state: receipt.state,
        tokens: result.input + result.output,
      })
    );
  }
} else
  throw new Error(
    'Expected init, probe, workspace, provider, list, watch or run <message-id>'
  );
