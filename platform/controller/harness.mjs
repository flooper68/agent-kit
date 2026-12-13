import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// No API credentials, inherited project integrations or shell interpolation.
function command(cwd, name, args, input) {
  // Native Claude sign-in on macOS needs the user identity in a clean environment.
  const { HOME, PATH, LANG, TMPDIR, USER, LOGNAME, SHELL } = process.env;
  const proc = spawnSync(name, args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 90000,
    maxBuffer: 2 ** 20,
    env: { HOME, PATH, LANG, TMPDIR, USER, LOGNAME, SHELL },
  });
  if (proc.error || proc.status !== 0)
    throw new Error(
      name +
        ' failed or unavailable. Check the native login, model availability and local usage limits.'
    );
  return proc.stdout;
}

export function subscription(harness, input) {
  const cwd = mkdtempSync(join(tmpdir(), 'agent-kit-turn-'));
  try {
    if (harness === 'Codex') {
      const auth = spawnSync('codex', ['login', 'status'], {
        cwd,
        encoding: 'utf8',
        env: { HOME: process.env.HOME, PATH: process.env.PATH },
      });
      if (
        auth.status !== 0 ||
        !/logged in using chatgpt/i.test(auth.stderr + auth.stdout)
      )
        throw new Error('Sign in to Codex with ChatGPT first.');
      const raw = command(
        cwd,
        'codex',
        [
          'exec',
          '--ephemeral',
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
          '-',
        ],
        input
      );
      const events = raw
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      if (
        events.some((e) =>
          ['command_execution', 'mcp_tool_call', 'web_search'].includes(
            e.item?.type
          )
        )
      )
        throw new Error('Unexpected tool invocation');
      const body = events.findLast(
        (e) => e.type === 'item.completed' && e.item?.type === 'agent_message'
      )?.item.text;
      const usage = events.findLast((e) => e.type === 'turn.completed')?.usage;
      if (!body || !usage) throw new Error('Missing response or usage');
      return {
        body,
        input: usage.input_tokens,
        output: usage.output_tokens,
        cached: usage.cached_input_tokens ?? 0,
      };
    }
    if (harness === 'Claude Code') {
      const auth = JSON.parse(
        command(cwd, 'claude', ['auth', 'status', '--json'])
      );
      if (!auth.loggedIn || auth.authMethod !== 'claude.ai')
        throw new Error('Sign in to Claude Code with a subscription first.');
      const result = JSON.parse(
        command(
          cwd,
          'claude',
          [
            '-p',
            '--no-session-persistence',
            '--output-format',
            'json',
            '--strict-mcp-config',
            '--disable-slash-commands',
            '--setting-sources',
            '',
            '--tools',
            '',
            '--max-turns',
            '1',
          ],
          input
        )
      );
      if (result.is_error || !result.result || !result.usage)
        throw new Error('Claude returned no result');
      const u = result.usage;
      return {
        body: result.result,
        input:
          u.input_tokens +
          (u.cache_read_input_tokens || 0) +
          (u.cache_creation_input_tokens || 0),
        output: u.output_tokens,
        cached: u.cache_read_input_tokens || 0,
      };
    }
    throw new Error('No approved adapter for ' + harness);
  } finally {
    try {
      rmdirSync(cwd);
    } catch {
      /* retain non-empty directories for inspection */
    }
  }
}
