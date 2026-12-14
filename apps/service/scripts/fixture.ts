// Turns a raw recording (AGENT_KIT_RECORD) into a small fixture without
// anything personal: node scripts/fixture.ts <recording.jsonl> <fixture.jsonl>
// Read the result before you commit it.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error('Usage: fixture.ts <recording> <fixture>');

/** Account, machine and cost details, and long lists no mapping reads. */
const DROP = new Set(
  `signature usage mcp_tools memory_files categories skills_detail modelUsage model_usage_since_last_result tools mcp_servers
   agents skills plugins plugin_errors slash_commands terminal_slash_commands
   memory_paths account organization email written_at timestamp context_management
   unifiedWindows output_file report_message_uuids diagnostics iterations
   tool_use_result tool_result_meta subagent_stats request_id requestId
   overageDisabledReason overageStatus output_style
   total_cost_usd apiKeySource permission_suggestions account_uuid
   args _meta credential_expires_at`.split(/\s+/)
);
const IGNORED = /^(thinking_tokens|session_state_changed|hook_)/;

/** Long texts are summaries and listings of what is installed on the machine. */
const shorten = (text: string) =>
  text.length > 1_500 ? `${text.slice(0, 200)}…` : text;

const clean = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(clean);
  if (typeof value === 'string')
    return shorten(value)
      .replaceAll(/(\/private)?(\/tmp|\/var\/folders)\/[^\s"'`]*/g, '/tmp/work')
      .replaceAll(homedir(), '/home/me')
      .replaceAll(userInfo().username, 'me')
      .replaceAll(/[\w.+-]+@[\w-]+\.\w+/g, 'me@example.com');
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !DROP.has(key))
      .map(([key, v]) => [key, clean(v)])
  );
};

const lines = readFileSync(from, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as Record<string, unknown>)
  // Lists the skills that are installed on the machine.
  .filter((m) => !JSON.stringify(m).includes('available_commands_update'))
  .filter((m) =>
    m.method
      ? /^(item\/|turn\/(started|completed)|serverRequest|thread\/tokenUsage|session\/)/.test(
          `${m.method as string}/`
        )
      : m.type && !IGNORED.test(String(m.subtype ?? ''))
  )
  .map((m) => JSON.stringify(clean(m)));
writeFileSync(to, `${lines.join('\n')}\n`);
console.log(`${lines.length} messages written to ${to}`);
