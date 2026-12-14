import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agentEnv,
  logFile,
  nameFile,
  runProgram,
  serviceHome,
} from './system.ts';

const LABEL = 'me.flooper.agent-kit';
const plist = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? 0}`;
const commandLink = join(homedir(), '.local/bin/agent-kit');

/** Node calls `node:sqlite` experimental at every start. That is known. */
const QUIET = '--disable-warning=ExperimentalWarning';

const escape = (text: string) =>
  text.replace(/[<>&]/g, (c) => `&#${c.charCodeAt(0)};`);

/** What `launchd` is told: run at login, start again after a crash. */
export const launchAgent = (program: string, env: Record<string, string>) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${[process.execPath, QUIET, program, 'run']
    .map((part) => `<string>${escape(part)}</string>`)
    .join('')}</array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env)
    .map(
      ([key, value]) =>
        `<key>${escape(key)}</key><string>${escape(value)}</string>`
    )
    .join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>1</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>WorkingDirectory</key><string>${escape(homedir())}</string>
  <key>StandardOutPath</key><string>${escape(logFile())}</string>
  <key>StandardErrorPath</key><string>${escape(logFile())}</string>
</dict>
</plist>
`;

const launchctl = (...args: string[]) =>
  runProgram('/bin/launchctl', args, 30_000);

const isLoaded = async () =>
  (await launchctl('print', `${domain}/${LABEL}`)).ok;

const pause = () => new Promise((resolve) => setTimeout(resolve, 250));

const onlyOnMac = () => {
  if (platform() !== 'darwin')
    throw new Error('Installing the service works on macOS only so far.');
};

export async function start() {
  onlyOnMac();
  if (!existsSync(plist))
    throw new Error(
      'The service is not installed. Run: agent-kit service install'
    );
  if (await isLoaded()) return;
  // `bootstrap` fails for a moment after `bootout` while the old process ends.
  for (let attempt = 0; ; attempt++) {
    const { ok, output } = await launchctl('bootstrap', domain, plist);
    if (ok) return;
    if (attempt === 20) throw new Error(output);
    await pause();
  }
}

export async function stop() {
  onlyOnMac();
  if (!(await isLoaded())) return;
  await launchctl('bootout', `${domain}/${LABEL}`);
  // `bootout` returns before the old process is gone.
  for (let i = 0; i < 60 && (await isLoaded()); i++) await pause();
}

/** Copies this program into the service's folder, so that the app can move or go. */
export async function install(name?: string) {
  onlyOnMac();
  const source = fileURLToPath(import.meta.url);
  if (!source.endsWith('.js'))
    throw new Error('Build first: bun run build, then run dist/agent-kit.js.');
  const program = join(serviceHome(), 'bin/agent-kit.js');
  mkdirSync(dirname(program), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(plist), { recursive: true });
  if (name) writeFileSync(nameFile(), name);
  await stop();
  if (source !== program) copyFileSync(source, program);

  const command = join(serviceHome(), 'bin/agent-kit');
  writeFileSync(
    command,
    `#!/bin/sh\nexec "${process.execPath}" ${QUIET} "${program}" "$@"\n`
  );
  chmodSync(command, 0o755);
  if (existsSync(dirname(commandLink)) && ownsLink(command)) {
    rmSync(commandLink, { force: true });
    symlinkSync(command, commandLink);
  }

  const env: Record<string, string> = { PATH: agentEnv().PATH! };
  for (const [key, value] of Object.entries(process.env))
    if (/^AGENT_KIT_(HOME|PORT)$/.test(key) && value) env[key] = value;
  writeFileSync(plist, launchAgent(program, env));
  await start();
}

/** True when the command's place is free or already ours. */
const ownsLink = (command: string) => {
  try {
    return (
      lstatSync(commandLink).isSymbolicLink() &&
      readlinkSync(commandLink) === command
    );
  } catch {
    return true;
  }
};

/** Removes the program. Threads, files and the token stay. */
export async function uninstall() {
  await stop();
  const command = join(serviceHome(), 'bin/agent-kit');
  if (ownsLink(command)) rmSync(commandLink, { force: true });
  rmSync(plist, { force: true });
  rmSync(join(serviceHome(), 'bin'), { recursive: true, force: true });
}
