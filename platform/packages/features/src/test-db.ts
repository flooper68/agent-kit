import { Database } from 'bun:sqlite';
export async function testDb() {
  const raw = new Database(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const name of new Bun.Glob('*.sql')
    .scanSync({ cwd: import.meta.dir + '/../migrations' })
    .toArray()
    .sort()) {
    raw.exec(await Bun.file(import.meta.dir + '/../migrations/' + name).text());
  }
  function prepare(sql: string, params: any[] = []) {
    const statement = raw.prepare(sql);
    return {
      bind: (...args: any[]) => prepare(sql, args),
      run: () => ({ meta: statement.run(...params) }),
      first: () => statement.get(...params),
      all: () => ({ results: statement.all(...params) }),
    };
  }
  const db = {
    prepare,
    batch: raw.transaction((q: any[]) => q.map((item) => item.run())),
  } as unknown as D1Database;
  return { db, raw };
}
