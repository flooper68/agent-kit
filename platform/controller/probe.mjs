import { profileFor } from './session.mjs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { arch, platform } from 'node:os';

function available(name, args) {
  const { HOME, PATH, TMPDIR, USER, LOGNAME, SHELL, LANG } = process.env;
  const profile = profileFor(join(homedir(), '.agent-kit'));
  const p = spawnSync(name, args, {
    encoding: 'utf8',
    timeout: 8000,
    env: {
      HOME,
      PATH,
      TMPDIR,
      USER,
      LOGNAME,
      SHELL,
      LANG,
      CODEX_HOME: profile.codexHome,
      CLAUDE_CONFIG_DIR: profile.claudeConfigDir,
    },
  });
  return p.status === 0;
}
export function capabilities() {
  const features = ['Manual'];
  if (
    process.env.AK_OPTIONAL_RUNTIME === 'Pi' &&
    available('pi', ['--version'])
  )
    features.push('Pi');
  if (
    process.env.AK_OPTIONAL_RUNTIME === 'Antigravity' &&
    available('agy', ['--version'])
  )
    features.push('Antigravity');
  if (process.env.AK_HOST_TYPE === 'ssh' && process.env.SSH_CONNECTION)
    features.push('SSH host');
  if (available('codex', ['login', 'status'])) features.push('Codex');
  if (available('claude', ['auth', 'status', '--json']))
    features.push('Claude Code');
  if (available('ffmpeg', ['-version']) && available('ffprobe', ['-version']))
    features.push('FFmpeg');
  if (existsSync('/Applications/Google Chrome.app')) features.push('Browser');
  if (existsSync('/Applications/Blender.app/Contents/MacOS/Blender'))
    features.push('Blender');
  return { platform: platform() + '/' + arch(), features };
}
