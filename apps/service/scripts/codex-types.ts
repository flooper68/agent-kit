// Writes the part of Codex's protocol that Agent Kit uses, as the installed
// `codex` describes it: node scripts/codex-types.ts
// Run it after a Codex upgrade and look at the difference.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const USED =
  `InitializeParams RequestId v2/ThreadStartParams v2/ThreadResumeParams
  v2/TurnStartParams v2/TurnSteerParams v2/ThreadItem v2/Turn v2/Model
  v2/ThreadTokenUsage v2/RateLimitSnapshot v2/Account
  v2/ErrorNotification v2/LoginAccountResponse v2/ToolRequestUserInputQuestion
  v2/CommandExecutionRequestApprovalParams v2/FileChangeRequestApprovalParams
  v2/PermissionsRequestApprovalParams v2/McpServerElicitationRequestParams`.split(
    /\s+/
  );

const from = mkdtempSync(join(tmpdir(), 'codex-types-'));
const to = join(import.meta.dirname, '../src/adapters/codex/protocol');
execFileSync('codex', ['app-server', 'generate-ts', '--out', from]);
rmSync(to, { recursive: true, force: true });

const done = new Set<string>();
const copy = (file: string) => {
  if (done.has(file)) return;
  done.add(file);
  const text = readFileSync(join(from, file), 'utf8').replace(
    /from "(\.[^"]+)"/g,
    (_, path: string) => {
      const target = relative(from, join(from, dirname(file), `${path}.ts`));
      copy(target);
      return `from "${path}.ts"`;
    }
  );
  mkdirSync(dirname(join(to, file)), { recursive: true });
  writeFileSync(join(to, file), text);
};
for (const name of USED) copy(`${name}.ts`);
const version = execFileSync('codex', ['--version'], { encoding: 'utf8' });
writeFileSync(join(to, 'VERSION'), version);
rmSync(from, { recursive: true });
console.log(`${done.size} files from ${version.trim()}`);
