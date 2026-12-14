import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { AgentKind } from '@agent-kit/protocol';
import type { Source } from '../programs.ts';

// Small programs in place of the real ones, so that tests can install and
// update something. `newest.json` beside them says what there is to get. The
// variable FAKE_UPDATE changes how it goes: `slow`, `disk`, `same`, or
// `seen`, which takes long enough to look at it.

const readNewest = (folder: string) => {
  try {
    return JSON.parse(
      readFileSync(join(folder, 'newest.json'), 'utf8')
    ) as Partial<Record<AgentKind, string>>;
  } catch {
    return {};
  }
};

/** Writes the program again, with another version in its second line. */
const write = (path: string, version: string) => `
case "$FAKE_UPDATE" in
  slow) sleep 30 ;;
  seen) sleep 0.5 ;;
  disk) echo "write: No space left on device" >&2; exit 1 ;;
  same) exit 0 ;;
esac
cat > '${path}' <<'END'
${program(path, version)}
END
chmod +x '${path}'
`;
const program = (path: string, version: string) => `#!/bin/sh
version=${version}
[ "$1" = update ] && exec sh '${path}.update'`;

export const fakeVersion = (folder: string, kind: AgentKind) => {
  try {
    const text = readFileSync(join(folder, kind), 'utf8');
    return /version=(.*)/.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
};

/** The first time each program is there, in version 1.0.0. */
export function fakeSources(
  folder: string,
  kinds: AgentKind[]
): Partial<Record<AgentKind, Source>> {
  const fresh = !existsSync(folder);
  mkdirSync(folder, { recursive: true });
  return Object.fromEntries(
    kinds.map((kind) => {
      const path = join(folder, kind);
      if (fresh) {
        writeFileSync(path, program(path, '1.0.0'));
        chmodSync(path, 0o755);
      }
      const source: Source = {
        name: kind,
        shell: 'sh',
        find: () => (existsSync(path) ? path : null),
        script: async () => write(path, readNewest(folder)[kind] ?? '1.0.0'),
        own: () => !existsSync(`${path}.other`),
        newest: async () => {
          const version = readNewest(folder)[kind] ?? '';
          writeFileSync(`${path}.update`, write(path, version || '1.0.0'));
          return version;
        },
      };
      return [kind, source];
    })
  );
}
