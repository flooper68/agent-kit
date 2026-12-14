import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { message } from './common.ts';
import { builtProgram } from './install.ts';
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

const word = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * Runs on the other machine, on macOS and Linux. Brings the program, finds
 * Node 24 or downloads it from nodejs.org, and lets the program install itself.
 */
export const installScript = (
  program: Buffer,
  { name, force, update }: { name?: string; force: boolean; update: boolean }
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
"$node" --disable-warning=ExperimentalWarning "$new/agent-kit.js" service install ${name ? word(name) : ''} ${force ? '--force' : ''} </dev/null
`;

const ssh = (host: string, shell: string, input: string) =>
  new Promise<{ ok: boolean; output: string }>((resolve) => {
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
    child.on('error', (error) => resolve({ ok: false, output: error.message }));
    child.on('close', (code) =>
      resolve({ ok: code === 0, output: output.trim() })
    );
    child.stdin.end(input);
  });

const installOn = async (
  host: string,
  options: { name?: string; force: boolean; update: boolean }
) => {
  const there = await ssh(host, 'uname -s', '');
  // Windows answers for its own shell. The service runs in WSL.
  const shell = /Darwin|Linux/.test(there.output)
    ? 'sh'
    : /Windows|not recognized|uname/i.test(there.output)
      ? 'wsl.exe sh'
      : null;
  if (!shell) throw new Error(there.output || 'It does not answer.');
  const script = installScript(readFileSync(builtProgram()), options);
  const { ok, output } = await ssh(host, shell, script);
  if (!ok) throw new Error(output || 'It failed without saying why.');
  return output;
};

export async function installRemote(
  host: string,
  name: string | undefined,
  force: boolean
) {
  console.log(await installOn(host, { name, force, update: false }));
  if (!hosts().includes(host))
    writeFileSync(hostsFile(), `${[...hosts(), host].join('\n')}\n`);
}

/** Gives every machine that was installed from here this version. */
export async function updateAll(force: boolean) {
  console.log(`${machineName()}: has this version`);
  const known = hosts();
  if (!known.length)
    console.log(
      'No other machine was installed from here. Use: agent-kit install <ssh name>'
    );
  const results = await Promise.all(
    known.map(async (host) => {
      try {
        await installOn(host, { force, update: true });
        console.log(`${host}: updated`);
        return true;
      } catch (error) {
        console.log(`${host}: not updated. ${message(error)}`);
        return false;
      }
    })
  );
  if (results.includes(false)) process.exitCode = 1;
}
