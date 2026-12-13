import { spawn, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function decodeEvent(harness, event, result) {
  if (harness === 'Pi') {
    if (event.type === 'session') result.session = event.id;
    if (
      event.type === 'message_update' &&
      event.assistantMessageEvent?.type === 'text_delta'
    )
      result.body += event.assistantMessageEvent.delta;
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const m = event.message;
      result.body = m.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('');
      result.model = m.model;
      if (m.usage) {
        result.cached = m.usage.cacheRead || 0;
        result.input =
          m.usage.input + result.cached + (m.usage.cacheWrite || 0);
        result.output = m.usage.output;
      }
    }
    return;
  }
  if (harness === 'Antigravity') {
    if (event.event === 'init') result.session = event.conversation_id;
    if (
      event.event === 'step_update' &&
      event.step_update?.step_type === 'agent_response'
    )
      result.body += event.step_update.text_delta || '';
    const r = event.result;
    if (event.event === 'result' && r?.usage && r.status !== 'ERROR') {
      result.body = r.response;
      result.session = r.conversation_id;
      result.input = r.usage.input_tokens;
      result.output = r.usage.output_tokens;
      result.cached = r.usage.cache_read_tokens || 0;
    }
    return;
  }
  if (harness === 'Codex') {
    if (event.type === 'thread.started') result.session = event.thread_id;
    if (event.item?.type === 'agent_message') result.body = event.item.text;
    if (event.type === 'turn.completed' && event.usage) {
      result.input = event.usage.input_tokens;
      result.output = event.usage.output_tokens;
      result.cached = event.usage.cached_input_tokens ?? 0;
    }
  } else {
    if (event.session_id) result.session = event.session_id;
    if (event.type === 'system' && event.subtype === 'init')
      result.model = event.model;
    if (event.type === 'result' && Number.isFinite(event.total_cost_usd))
      result.micros = Math.round(event.total_cost_usd * 1e6);
    if (
      event.type === 'stream_event' &&
      event.event?.delta?.type === 'text_delta'
    )
      result.body += event.event.delta.text;
    if (event.type === 'result' && !event.is_error && event.usage) {
      result.body = event.result;
      const u = event.usage;
      result.input =
        u.input_tokens +
        (u.cache_read_input_tokens || 0) +
        (u.cache_creation_input_tokens || 0);
      result.output = u.output_tokens;
      result.cached = u.cache_read_input_tokens || 0;
    }
  }
}

export function nativeArgs(harness, session) {
  if (session && !uuid.test(session))
    throw new Error('Invalid local session reference');
  if (harness === 'Pi')
    return [
      '--mode',
      'json',
      '--print',
      '--no-tools',
      '--no-extensions',
      ...(session ? ['--session', session] : []),
    ];
  if (harness === 'Antigravity')
    return [
      '--mode',
      'default',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      ...(session ? ['--conversation', session] : []),
    ];
  if (harness === 'Codex')
    return [
      'exec',
      '--ignore-user-config',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'multi_agent',
      '-c',
      'web_search="disabled"',
      '-c',
      'model_reasoning_effort="low"',
      '--json',
      ...(session ? ['resume', session] : []),
      '-',
    ];
  if (harness === 'Claude Code')
    return [
      '-p',
      '--verbose',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--setting-sources',
      '',
      '--tools',
      '',
      '--max-turns',
      '1',
      ...(session ? ['--resume', session] : []),
    ];
  throw new Error('No approved adapter');
}

export async function nativeTurn({ dir, job, progress, profile = {} }) {
  if (!uuid.test(job.thread_id)) throw new Error('Invalid thread');
  const { HOME, PATH, LANG, TMPDIR, USER, LOGNAME, SHELL } = process.env;
  const env = { HOME, PATH, LANG, TMPDIR, USER, LOGNAME, SHELL };
  const optional = job.harness === 'Pi' || job.harness === 'Antigravity';
  if (optional && process.env.AK_OPTIONAL_RUNTIME !== job.harness)
    throw new Error(
      'Optional provider is disabled. Choose a client explicitly on this host.'
    );
  const claude = job.harness === 'Claude Code';
  if (claude && profile.claudeConfigDir)
    env.CLAUDE_CONFIG_DIR = profile.claudeConfigDir;
  if (!claude && profile.codexHome) env.CODEX_HOME = profile.codexHome;
  const cwd = join(dir, 'sessions', job.thread_id);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const file = join(cwd, 'session.json');
  const previous = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : null;
  if (
    previous &&
    (previous.harness !== job.harness ||
      previous.profile !== (job.profile || 'default'))
  )
    throw new Error('Session profile mismatch');
  const args = nativeArgs(job.harness, previous?.id);
  const connectors = JSON.parse(job.connectors || '[]');
  if (optional && connectors.length)
    throw new Error('Gateway adapter unavailable on this runtime');
  if (connectors.length) {
    const server = {
      command: process.execPath,
      args: [
        fileURLToPath(new URL('./bridge.mjs', import.meta.url)),
        job.id,
        JSON.stringify(connectors),
      ],
    };
    if (claude)
      args.push(
        '--mcp-config',
        JSON.stringify({ mcpServers: { agentkit: server } })
      );
    else
      args.splice(
        1,
        0,
        '-c',
        'mcp_servers.agentkit.command=' + JSON.stringify(server.command),
        '-c',
        'mcp_servers.agentkit.args=' + JSON.stringify(server.args)
      );
  }
  const name = optional
    ? job.harness === 'Pi'
      ? 'pi'
      : 'agy'
    : claude
      ? 'claude'
      : 'codex';
  const status = spawnSync(
    name,
    optional
      ? ['--version']
      : claude
        ? ['auth', 'status', '--json']
        : ['login', 'status'],
    { env, cwd, timeout: 12000, encoding: 'utf8' }
  );
  if (status.status !== 0) throw new Error('Native login required');
  if (claude) {
    const who = JSON.parse(status.stdout);
    if (!who.loggedIn || who.authMethod !== 'claude.ai')
      throw new Error('Claude subscription required');
  } else if (
    !optional &&
    !/logged in using chatgpt/i.test(status.stdout + status.stderr)
  )
    throw new Error('ChatGPT login required');
  const result = {
    body: '',
    session: null,
    input: null,
    output: null,
    cached: 0,
  };
  const child = spawn(name, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let stopped = false,
    reporting = false,
    seq = 0;
  const stop = () => {
    stopped = true;
    child.kill('SIGTERM');
  };
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  const pulse = async () => {
    if (!progress || reporting || stopped) return;
    reporting = true;
    try {
      if (!(await progress(++seq, result.body.slice(0, 8000)))) stop();
    } catch {
      stop();
    } finally {
      reporting = false;
    }
  };
  const timer = setTimeout(stop, 120000),
    poll = setInterval(pulse, 1200);
  const hard = setTimeout(() => child.kill('SIGKILL'), 125000);
  child.stdin.on('error', () => stop());
  const prompt = job.instructions
    ? [
        'Role instructions:',
        job.instructions,
        job.children && job.children !== '[]'
          ? 'To propose a child, return only JSON with action "delegate", role (an allowed revision ID), title and task. Allowed revision IDs: ' +
            job.children
          : '',
        'Message:',
        job.body,
      ].join('\n')
    : job.body;
  child.stdin.end(
    job.harness === 'Antigravity'
      ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n'
      : prompt
  );
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.trim()) continue;
      const before = result.session;
      decodeEvent(job.harness, JSON.parse(line), result);
      if (!before && uuid.test(result.session)) {
        writeFileSync(
          file + '.tmp',
          JSON.stringify({
            id: result.session,
            harness: job.harness,
            profile: job.profile || 'default',
          }),
          { mode: 0o600 }
        );
        renameSync(file + '.tmp', file);
      }
    }
    const code = await exit;
    if (
      stopped ||
      code !== 0 ||
      !result.body ||
      !uuid.test(result.session) ||
      !Number.isSafeInteger(result.input) ||
      !Number.isSafeInteger(result.output)
    )
      throw new Error('Native turn interrupted or incomplete');
    writeFileSync(
      file + '.tmp',
      JSON.stringify({
        id: result.session,
        harness: job.harness,
        profile: job.profile || 'default',
      }),
      { mode: 0o600 }
    );
    renameSync(file + '.tmp', file);
    return {
      body: result.body,
      input: result.input,
      output: result.output,
      cached: result.cached,
      model: result.model,
      micros: result.micros,
    };
  } finally {
    clearTimeout(timer);
    clearTimeout(hard);
    clearInterval(poll);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}
