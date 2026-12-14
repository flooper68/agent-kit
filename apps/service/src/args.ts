import type { AgentKind } from '@agent-kit/protocol';
import { UserError } from './common.ts';

// Launch arguments for an agent's program. They go to it without a shell.

/** Words as a shell would split them, with quotes but without anything else. */
export function splitArgs(text: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && /["\\]/.test(text[i + 1] ?? ''))
        word += text[++i]!;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (c === '\\' && i + 1 < text.length)
      word = (word ?? '') + text[++i]!;
    else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + c;
  }
  if (quote) throw new UserError('A quote is not closed.');
  if (word !== null) words.push(word);
  return words;
}

const list = (text: string) => new Set(text.trim().split(/\s+/));

/**
 * What decides about permissions, the model and the conversation belongs to the
 * thread. The rest here would end the program or take it away from the service.
 */
const REFUSED: Partial<Record<AgentKind, Set<string>>> = {
  claude: list(`
    permission-mode dangerously-skip-permissions permission-prompts
    allow-dangerously-skip-permissions permission-prompt-tool allowedtools
    allowed-tools disallowedtools disallowed-tools tools settings
    setting-sources managed-settings agent agents model effort thinking
    thinking-display max-thinking-tokens autocompact continue resume session-id
    fork-session from-pr resume-session-at allow-account-switch
    no-session-persistence teleport cloud remote environment bg background
    desktop worktree tmux remote-control print input-format output-format
    include-partial-messages forward-subagent-text replay-user-messages verbose
    json-schema system-prompt system-prompt-file append-system-prompt
    append-system-prompt-file sdk-url await-initialize initialize-fields
    prompt-suggestions version help
  `),
  codex: list(`
    listen stdio startup-sign-out startup-oauth print-startup-config
    startup-client-info code-mode-host model sandbox ask-for-approval full-auto
    yolo dangerously-bypass-approvals-and-sandbox dangerously-bypass-hook-trust
    profile cd remote version help
  `),
};
REFUSED.fake = REFUSED.claude;
/** The same, as keys of Codex's `--config`. */
const CODEX_KEYS = list(`
  approval_policy approvals_reviewer sandbox_mode sandbox_workspace_write
  sandbox_permissions default_permissions permissions model model_provider
  model_reasoning_effort profile profiles projects developer_instructions
  instructions thread_unload_delay_secs
`);
const SHORT: Partial<Record<AgentKind, Record<string, string>>> = {
  codex: { '-c': '--config' },
};

const refuse = (word: string): never => {
  throw new UserError(
    `${word} cannot be used here: Agent Kit or the thread decides this.`
  );
};

/**
 * The arguments, each as one word: `--name=value`. So a value can never become
 * a command of the program, such as `update`.
 */
export function readArgs(kind: AgentKind, text: string): string[] {
  const args: string[] = [];
  const words = splitArgs(text);
  for (let i = 0; i < words.length; i++) {
    const word = SHORT[kind]?.[words[i]!] ?? words[i]!;
    const [, name, , given] = /^--([a-z][\w-]*)(=([^]*))?$/i.exec(word) ?? [];
    if (!name)
      throw new UserError(
        word.startsWith('-')
          ? `Write ${word} in its long form, such as --name.`
          : `“${word}” belongs to no argument. Write --name value.`
      );
    const plain = name.toLowerCase().replaceAll('_', '-');
    if (REFUSED[kind]?.has(plain)) refuse(`--${name}`);
    const next = words[i + 1];
    const value =
      given ??
      (next !== undefined && !next.startsWith('-') ? words[++i] : null);
    if (kind === 'codex' && plain === 'config') {
      const [key = ''] = (value ?? '').split('=');
      const path = key.replace(/["'\s]/g, '');
      if (
        CODEX_KEYS.has(path.split('.')[0]!) ||
        /^mcp_servers(\.agent-kit|$)/.test(path)
      )
        refuse(`--config ${path}`);
    }
    args.push(value === null ? `--${name}` : `--${name}=${value}`);
  }
  return args;
}
