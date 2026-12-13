import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { develop } from './development.mjs';
export const scenarios = [
  'development',
  'support',
  'marketing',
  'devops',
  'attribution',
  'threads',
];
export async function runFixture(scenario) {
  if (!scenarios.includes(scenario)) throw new Error('Unsupported scenario');
  const id = randomUUID(),
    started = Date.now();
  const dir = resolve(
    fileURLToPath(new URL('../../tmp/ak-lab/', import.meta.url)),
    id
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const events = [];
  const record = (actor, event, detail) =>
    events.push({
      seq: events.length + 1,
      actor,
      event,
      detail,
      ms: Date.now() - started,
    });
  if (scenario === 'development' || scenario === 'support')
    await develop(dir, record, scenario === 'support');
  if (scenario === 'marketing')
    await (await import('./marketing.mjs')).video(dir, record);
  if (['devops', 'attribution', 'threads'].includes(scenario))
    await (
      await import('./operations.mjs')
    ).operations(dir, record, scenario, id);
  const artifacts = readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isFile())
    .map((name) => ({
      name,
      digest: createHash('sha256')
        .update(readFileSync(join(dir, name)))
        .digest('hex'),
    }));
  const report = {
    id,
    scenario,
    mode: 'fixture',
    started,
    elapsed: Date.now() - started,
    events,
    artifacts,
  };
  writeFileSync(join(dir, 'evidence.json'), JSON.stringify(report, null, 2));
  return report;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runFixture(process.argv[2]);
  console.log(
    JSON.stringify({
      scenario: report.scenario,
      id: report.id,
      steps: report.events.map((e) => e.event),
      files: report.artifacts.length,
    })
  );
}
