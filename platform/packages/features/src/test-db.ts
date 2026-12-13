import { Database, type SQLQueryBindings } from 'bun:sqlite';
export async function testDb(before?: string) {
  const raw = new Database(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const name of new Bun.Glob('*.sql')
    .scanSync({ cwd: import.meta.dir + '/../migrations' })
    .toArray()
    .sort()) {
    if (name === before) break;
    raw.exec(await Bun.file(import.meta.dir + '/../migrations/' + name).text());
  }
  function prepare(sql: string, params: SQLQueryBindings[] = []) {
    const statement = raw.prepare(sql);
    return {
      bind: (...args: SQLQueryBindings[]) => prepare(sql, args),
      run: () => ({ meta: statement.run(...params) }),
      first: () => statement.get(...params),
      all: () => ({ results: statement.all(...params) }),
    };
  }
  const db = {
    prepare,
    batch: raw.transaction((q: ReturnType<typeof prepare>[]) =>
      q.map((item) => item.run())
    ),
  } as unknown as D1Database;
  return { db, raw };
}
