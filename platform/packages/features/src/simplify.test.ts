import { test, expect } from 'bun:test';
import { testDb } from './test-db';
import { route, activeRules, applyRule } from './automation';
import { listThreads } from './threads';

test('upgrade keeps schedules and deduplication intact without waking retired integrations', async () => {
  const migration = '0022_simplify.sql';
  const { db, raw } = await testDb(migration);
  raw.exec(
    "INSERT INTO threads(id,title,role,harness,target,state,depth,budget,created_at) VALUES('t','Test','Reviewer','Manual','Owner inbox','active',0,1,1),('f','Lab','Developer','Local fixture','Mac controller','active',0,1,1)"
  );
  for (const source of ['schedule', 'github', 'pipeline', 'incident']) {
    raw
      .prepare(
        "INSERT INTO rules(id,title,thread,source,cadence,instruction,created) VALUES(?,?,'t',?,5,'Test',1)"
      )
      .run(source, source, source);
    await route(db, source, 'event:previous', 'test');
  }
  raw.exec(
    await Bun.file(import.meta.dir + '/../migrations/' + migration).text()
  );
  expect(raw.query('PRAGMA foreign_key_check').all()).toEqual([]);
  expect((await activeRules(db)).map((rule) => rule.source)).toEqual([
    'schedule',
  ]);
  expect(await route(db, 'schedule', 'event:previous', 'test')).toBe(false);
  expect(await route(db, 'github', 'event:next', 'test')).toBe(false);
  expect(raw.query('SELECT id FROM messages').all()).toHaveLength(4);
  expect(raw.query('SELECT id FROM historical_deliveries').all()).toHaveLength(
    4
  );
  expect((await listThreads(db)).map((t) => t.id)).toEqual(['t']);
  expect(await route(db, 'schedule', 'event:next', 'test')).toBe(true);
  expect(raw.query('SELECT id FROM messages').all()).toHaveLength(5);
  const form = new FormData();
  form.set('action', 'create');
  form.set('cadence', '5');
  for (const source of ['github', 'pipeline', 'incident']) {
    form.set('source', source);
    await expect(applyRule(db, form)).rejects.toThrow('Invalid source');
  }
  raw.close();
});

test('only the claiming role must be current, while archived ancestors still block work', async () => {
  const { raw } = await testDb();
  raw.exec(`
    INSERT INTO roles (id,name,revision,instructions,harness,budget,children,created,published,retired)
      VALUES ('old','Parent',1,'Plan','Manual',1,'[]',1,1,2),('live','Child',1,'Review','Manual',1,'[]',1,1,NULL);
    INSERT INTO threads (id,parent_id,title,role,role_id,harness,target,state,depth,budget,created_at)
      VALUES ('p',NULL,'Parent','Parent','old','Manual','Owner inbox','active',0,1,1),
             ('c','p','Child','Child','live','Manual','Owner inbox','active',1,1,1);
    INSERT INTO messages (id,thread_id,actor,body,created_at) VALUES ('m','c','Owner','Check',1);
    INSERT INTO controllers(id,label,public_key,created) VALUES('mac','Mac','test',1);
  `);
  const claim = raw.prepare(
    "INSERT INTO turns(message,controller,started,state) VALUES('m','mac',2,'claimed')"
  );
  raw.exec("UPDATE roles SET retired=2 WHERE id='live'");
  expect(claim.run().changes).toBe(0);
  raw.exec(
    "UPDATE roles SET retired=NULL WHERE id='live'; UPDATE threads SET state='archived' WHERE id='p'"
  );
  expect(claim.run().changes).toBe(0);
  raw.exec("UPDATE threads SET state='active' WHERE id='p'");
  expect(claim.run().changes).toBe(1);
  raw.close();
});
