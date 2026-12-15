import { cpSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const dist = join(here, 'dist');
// Always start from the two source directories. Removed pages must disappear
// from the public tree as well as from Pagefind.
rmSync(dist, { force: true, recursive: true });
cpSync(join(here, 'public'), dist, { recursive: true });
cpSync(join(here, '../docs/dist'), join(dist, 'docs'), { recursive: true });
copyFileSync(join(dist, 'docs/llms.txt'), join(dist, 'llms.txt'));
