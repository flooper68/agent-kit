import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { message } from './common.ts';
import {
  Busy,
  builtProgram,
  checkIdle,
  install,
  isNewHere,
  waitUntilRunning,
} from './install.ts';
import { machineName, serviceHome } from './system.ts';

// Puts the service on other machines over SSH, with the person's own access.

/** The machines that were installed from here, one SSH name per line. */
const hostsFile = () => join(serviceHome(), 'ssh-hosts');
const hosts = () => {
  try {
    return readFileSync(hostsFile(), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

/** How the program ends when threads work there. */
export const BUSY = 3;

const word = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Runs on the other machine, on macOS and Linux. Brings the program, finds
 * Node 24 or downloads it from nodejs.org, and lets the program do the rest.
 */
export const installScript = (
  program: Buffer,
  command: string,
  update: boolean
) => `set -eu
umask 077
home="\${AGENT_KIT_HOME:-$HOME/.agent-kit}"
${update ? `[ -f "$home/bin/agent-kit.js" ] || { echo "Agent Kit is not installed here." >&2; exit 1; }` : ''}
mkdir -p "$home/bin"
new="$home/bin/incoming"
rm -rf "$new"
mkdir "$new"
trap 'rm -rf "$new"' EXIT
base64 -d > "$new/agent-kit.js" <<'END_OF_PROGRAM'
${program.toString('base64').replace(/(.{76})/g, '$1\n')}
END_OF_PROGRAM
node=""
for each in "$home/bin/node" "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/v2[4-9]*/bin/node; do
  if [ -x "$each" ] && [ "$("$each" -p 'Number(process.versions.node.split(".")[0]) >= 24' </dev/null 2>/dev/null)" = true ]; then
    node="$each"
    break
  fi
done
if [ -z "$node" ]; then
  version=v${process.versions.node}
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "This system is not supported." >&2; exit 1 ;; esac
  case "$(uname -m)" in arm64 | aarch64) cpu=arm64 ;; x86_64) cpu=x64 ;; *) echo "This processor is not supported." >&2; exit 1 ;; esac
  file="node-$version-$os-$cpu"
  echo "Downloading Node $version"
  curl -fsSL -o "$new/node.tar.gz" "https://nodejs.org/dist/$version/$file.tar.gz" </dev/null
  wanted="$(curl -fsSL "https://nodejs.org/dist/$version/SHASUMS256.txt" </dev/null | awk -v f="$file.tar.gz" '$2 == f { print $1 }')"
  if command -v sha256sum >/dev/null; then got="$(sha256sum "$new/node.tar.gz")"; else got="$(shasum -a 256 "$new/node.tar.gz")"; fi
  [ -n "$wanted" ] && [ "\${got%% *}" = "$wanted" ] || { echo "The downloaded Node is damaged." >&2; exit 1; }
  tar -xzf "$new/node.tar.gz" -C "$new" "$file/bin/node"
  mv "$new/$file/bin/node" "$home/bin/node"
  node="$home/bin/node"
fi
"$node" --disable-warning=ExperimentalWarning "$new/agent-kit.js" ${command} </dev/null
`;

const ssh = (host: string, shell: string, input: string) =>
  new Promise<{ code: number | null; output: string }>((resolve) => {
    // Never asks for a password: several machines are updated at once.
    const child = spawn(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '--', host, shell],
      { timeout: 10 * 60_000 }
    );
    let output = '';
    child.stdout.on('data', (part) => (output += part));
    child.stderr.on('data', (part) => (output += part));
    child.stdin.on('error', () => {});
    child.on('error', (error) =>
      resolve({ code: null, output: error.message })
    );
    child.on('close', (code) => resolve({ code, output: output.trim() }));
    child.stdin.end(input);
  });

/** Runs a command of this program there, before or without installing it. */
const runOn = async (host: string, command: string, update: boolean) => {
  const there = await ssh(host, 'uname -s', '');
  // Windows answers for its own shell. The service runs in WSL.
  const shell = /Darwin|Linux/.test(there.output)
    ? 'sh'
    : /Windows|not recognized|uname/i.test(there.output)
      ? 'wsl.exe sh'
      : null;
  if (!shell) throw new Error(there.output || 'It does not answer.');
  const script = installScript(readFileSync(builtProgram()), command, update);
  const { code, output } = await ssh(host, shell, script);
  if (code === BUSY) throw new Busy(output);
  if (code !== 0) throw new Error(output || 'It failed without saying why.');
  return output;
};
const installCommand = (force: boolean, name?: string) =>
  ['service install', name && word(name), force && '--force']
    .filter(Boolean)
    .join(' ');

export async function installRemote(
  host: string,
  name: string | undefined,
  force: boolean
) {
  console.log(await runOn(host, installCommand(force, name), false));
  if (!hosts().includes(host))
    writeFileSync(hostsFile(), `${[...hosts(), host].join('\n')}\n`);
}

export interface Target {
  name: string;
  /** Fails with `Busy` while threads work there, and otherwise when it is away. */
  check(): Promise<unknown>;
  update(force: boolean): Promise<unknown>;
}
const remote = (host: string): Target => ({
  name: host,
  check: () => runOn(host, 'service check', true),
  update: (force) => runOn(host, installCommand(force), true),
});
const here = (): Target => ({
  name: machineName(),
  check: checkIdle,
  update: async (force) => {
    await install(undefined, force);
    await waitUntilRunning();
  },
});

/**
 * Gives this version to every machine that was installed from here, and to this
 * one. All are asked first: when something runs on one, none is updated, so that
 * the versions stay together.
 */
export async function updateAll(
  { force, skipOffline }: { force: boolean; skipOffline: boolean },
  targets = [...(isNewHere() ? [here()] : []), ...hosts().map(remote)]
) {
  const asked = await Promise.all(
    targets.map(async (target) => {
      try {
        await target.check();
        return { target, problem: null, busy: false };
      } catch (error) {
        return { target, problem: message(error), busy: error instanceof Busy };
      }
    })
  );
  const busy = asked.filter((a) => a.busy && !force);
  const away = asked.filter((a) => a.problem && !a.busy);
  for (const { target, problem } of [...busy, ...away])
    console.log(`${target.name}: ${problem}`);
  if (busy.length || (away.length && !skipOffline)) {
    console.log(
      busy.length
        ? 'No machine was updated, so that all keep the same version.'
        : 'No machine was updated. Add --skip-offline to update the others.'
    );
    process.exitCode = 1;
    return;
  }
  const ready = asked.filter((a) => !away.includes(a));
  if (!ready.length) console.log('There is no machine to update.');
  await Promise.all(
    ready.map(async ({ target }) => {
      try {
        await target.update(force);
        console.log(`${target.name}: updated`);
      } catch (error) {
        console.log(`${target.name}: not updated. ${message(error)}`);
        process.exitCode = 1;
      }
    })
  );
}
