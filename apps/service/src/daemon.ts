import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { logFile, runProgram } from './system.ts';

// Keeps the service running: `launchd` on macOS, `systemd` on Linux. Both start
// it at login, and again after a crash.

const LABEL = 'me.flooper.agent-kit';
const pause = () => new Promise((resolve) => setTimeout(resolve, 250));

export interface Daemon {
  installed(): boolean;
  write(command: string[], env: Record<string, string>): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
}

// --- macOS

const plist = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const domain = `gui/${process.getuid?.() ?? 0}`;

const escape = (text: string) =>
  text.replace(/[<>&]/g, (c) => `&#${c.charCodeAt(0)};`);

export const launchAgent = (command: string[], env: Record<string, string>) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${command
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

const launchd: Daemon = {
  installed: () => existsSync(plist),
  async write(command, env) {
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, launchAgent(command, env));
  },
  async start() {
    if (await isLoaded()) return;
    // `bootstrap` fails for a moment after `bootout` while the old process ends.
    for (let attempt = 0; ; attempt++) {
      const { ok, output } = await launchctl('bootstrap', domain, plist);
      if (ok) return;
      if (attempt === 20) throw new Error(output);
      await pause();
    }
  },
  async stop() {
    if (!(await isLoaded())) return;
    await launchctl('bootout', `${domain}/${LABEL}`);
    // `bootout` returns before the old process is gone.
    for (let i = 0; i < 60 && (await isLoaded()); i++) await pause();
  },
  remove: async () => rmSync(plist, { force: true }),
};

// --- Linux

const UNIT = 'agent-kit.service';
const unit = join(homedir(), '.config/systemd/user', UNIT);

/** Percent signs and dollars have a meaning in unit files. */
const quote = (text: string) =>
  `"${text.replace(/["\\]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`;

export const systemdUnit = (command: string[], env: Record<string, string>) =>
  `[Unit]
Description=Agent Kit

[Service]
ExecStart=${command.map(quote).join(' ')}
${Object.entries(env)
  .map(
    ([key, value]) =>
      `Environment="${`${key}=${value}`.replace(/["\\]/g, '\\$&').replaceAll('%', '%%')}"`
  )
  .join('\n')}
WorkingDirectory=%h
StandardOutput=append:${logFile().replaceAll('%', '%%')}
StandardError=inherit
Restart=always
RestartSec=1

[Install]
WantedBy=default.target
`;

const systemctl = async (...args: string[]) => {
  // Not set when the command comes in over SSH or from Windows.
  process.env.XDG_RUNTIME_DIR ??= `/run/user/${process.getuid?.() ?? 0}`;
  const { ok, output } = await runProgram(
    'systemctl',
    ['--user', ...args],
    60_000
  );
  if (!ok) throw new Error(output || `systemctl ${args.join(' ')} failed.`);
};

const isWsl = () => {
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
};

/**
 * Windows starts Linux only when something asks for it, and ends it when nothing
 * runs there. A small script in the person's Startup folder asks at sign-in.
 */
const windowsStartup = async () => {
  const powershell =
    '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
  const folder = await runProgram(powershell, [
    '-NoProfile',
    '-Command',
    "[Environment]::GetFolderPath('Startup')",
  ]);
  const path = await runProgram('wslpath', ['-u', folder.output.trim()]);
  return folder.ok && path.ok && path.output
    ? join(path.output, 'agent-kit.vbs')
    : null;
};

const systemd: Daemon = {
  installed: () => existsSync(unit),
  async write(command, env) {
    if (!existsSync('/run/systemd/system'))
      throw new Error(
        isWsl()
          ? 'systemd does not run here. Add these two lines to /etc/wsl.conf, run `wsl --shutdown` in Windows and try again:\n[boot]\nsystemd=true'
          : 'systemd does not run here.'
      );
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, systemdUnit(command, env));
    await systemctl('daemon-reload');
    await systemctl('enable', UNIT);
    // Keeps it running with nobody logged in. Needs no password for oneself.
    const linger = await runProgram('loginctl', ['enable-linger']);
    if (!linger.ok)
      console.log(
        'The service stops when you log out. To change that: sudo loginctl enable-linger $USER'
      );
    if (!isWsl()) return;
    const startup = await windowsStartup();
    if (!startup)
      return console.log(
        'Windows did not say where its Startup folder is. Start WSL at sign-in yourself.'
      );
    const distribution = process.env.WSL_DISTRO_NAME;
    writeFileSync(
      startup,
      `CreateObject("WScript.Shell").Run "wsl.exe ${distribution ? `-d ${distribution} ` : ''}--exec sleep infinity", 0, False\r\n`
    );
  },
  start: () => systemctl('restart', UNIT),
  stop: () => systemctl('stop', UNIT),
  async remove() {
    await systemctl('disable', UNIT).catch(() => {});
    rmSync(unit, { force: true });
    await systemctl('daemon-reload').catch(() => {});
    if (isWsl()) {
      const startup = await windowsStartup();
      if (startup) rmSync(startup, { force: true });
    }
  },
};

export const daemon = platform() === 'darwin' ? launchd : systemd;
