import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export async function operations(dir, record, scenario, id) {
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  db.exec(`CREATE TABLE inbox(id TEXT PRIMARY KEY,body TEXT,acked INTEGER DEFAULT 0);
 CREATE TABLE usage(id TEXT PRIMARY KEY,tokens INTEGER);
 CREATE TABLE incident(id TEXT PRIMARY KEY,source TEXT,state TEXT);
 CREATE TABLE attempts(id TEXT PRIMARY KEY,actor TEXT,parent TEXT,path TEXT,status INTEGER);
 CREATE TABLE receipts(id TEXT PRIMARY KEY,status INTEGER);`);
  let attempts = 0,
    unhealthy = false;
  const app = createServer((req, res) => {
    const key = req.headers['x-fixture-id'];
    if (!key) {
      res.writeHead(400).end();
      return;
    }
    const status =
      req.url === '/ticket' && ++attempts === 1
        ? 503
        : req.url === '/health' && unhealthy
          ? 503
          : 200;
    db.prepare('INSERT INTO receipts VALUES (?,?)').run(key, status);
    res
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify({ ok: status === 200 }));
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = 'http://127.0.0.1:' + app.address().port;
  const call = async (path, actor, parent) => {
    const key = randomUUID();
    let status;
    if (!['/ticket', '/health', '/model-fixture'].includes(path)) {
      status = 0;
    } else {
      const response = await fetch(base + path, {
        headers: { 'x-fixture-id': key },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      status = response.status;
      await response.json();
    }
    db.prepare('INSERT INTO attempts VALUES (?,?,?,?,?)').run(
      key,
      actor,
      parent,
      path,
      status
    );
    record(
      actor,
      status ? 'http.' + status : 'policy.denied',
      path + ' · ' + parent + ' · ' + key.slice(0, 8)
    );
    return status;
  };
  try {
    if (scenario === 'devops') {
      const emit = (source) =>
        db
          .prepare(
            "INSERT OR IGNORE INTO incident VALUES ('INC-1',?,'investigating')"
          )
          .run(source).changes;
      assert.equal(await call('/health', 'poller', id), 200);
      assert.equal(db.prepare('SELECT count(*) n FROM usage').get().n, 0);
      unhealthy = true;
      assert.equal(await call('/health', 'poller', id), 503);
      assert.equal(emit('poll'), 1);
      assert.equal(emit('late webhook'), 0);
      record(
        'incident manager',
        'incident.opened',
        'INC-1 · recovered by poll'
      );
      db.exec("UPDATE incident SET state='waiting for approval'");
      const approveRollback = (approved) =>
        approved &&
        db.prepare('SELECT state FROM incident').get().state ===
          'waiting for approval';
      assert.equal(approveRollback(false), false);
      record('policy', 'rollback.held', 'Owner approval required');
      unhealthy = false;
      for (let i = 0; i < 2; i++)
        assert.equal(await call('/health', 'health monitor', id), 200);
      db.exec("UPDATE incident SET state='recovered without intervention'");
      writeFileSync(
        join(dir, 'postmortem.md'),
        '# INC-1\n\n' +
          db.prepare('SELECT state FROM incident').get().state +
          ' after two fresh healthy observations. No rollback executed.\n'
      );
      record(
        'incident manager',
        'incident.recovered',
        'Two healthy observations'
      );
    } else if (scenario === 'threads') {
      const message = randomUUID();
      const send = () =>
        db
          .prepare('INSERT OR IGNORE INTO inbox(id,body) VALUES (?,?)')
          .run(message, 'Verify mobile export').changes;
      assert.equal(send(), 1);
      assert.equal(send(), 0);
      record('owner', 'message.queued', message);
      const reader = new DatabaseSync(join(dir, 'ledger.sqlite'));
      const claim = reader.prepare(
        'UPDATE inbox SET acked=1 WHERE id=? AND acked=0 RETURNING body'
      );
      assert.equal(claim.get(message).body, 'Verify mobile export');
      assert.equal(claim.get(message), undefined);
      reader.close();
      record('developer', 'message.acknowledged', message);
      writeFileSync(
        join(dir, 'reply.txt'),
        'Mobile export requested. Parent and owner share this reply.'
      );
      record('developer', 'reply.saved', 'Local shared artifact');
    } else {
      const parent = randomUUID();
      record('manager', 'thread.delegated', parent);
      assert.equal(
        await call('/model-fixture', 'local model stub', parent),
        200
      );
      const bill = () =>
        db.prepare('INSERT OR IGNORE INTO usage VALUES (?,120)').run(parent);
      bill();
      bill();
      assert.equal(
        db.prepare('SELECT sum(tokens) total FROM usage').get().total,
        120
      );
      const tool = randomUUID();
      record('developer', 'tool.called', tool);
      assert.equal(await call('/ticket', 'local tool', tool), 503);
      assert.equal(await call('/ticket', 'local tool', tool), 200);
      assert.equal(await call('/other', 'policy', parent), 0);
      const compare = () =>
        db
          .prepare(
            'SELECT a.id FROM attempts a LEFT JOIN receipts r ON r.id=a.id WHERE a.status>0 AND (r.id IS NULL OR r.status!=a.status) UNION SELECT r.id FROM receipts r LEFT JOIN attempts a ON a.id=r.id WHERE a.id IS NULL OR a.status=0'
          )
          .all().length;
      assert.equal(compare(), 0);
      assert.equal(db.prepare('SELECT count(*) n FROM receipts').get().n, 3);
      db.exec('SAVEPOINT missing; DELETE FROM receipts WHERE rowid=3');
      assert.equal(compare(), 1);
      db.exec('ROLLBACK TO missing; RELEASE missing');
      record(
        'auditor',
        'missing.detected',
        'One absent network receipt correctly flagged'
      );
      assert.equal(compare(), 0);
      record(
        'auditor',
        'coverage.matched',
        '3 transmissions · 1 denial · 1 synthetic usage entry'
      );
    }
    const rows = db.prepare('SELECT * FROM attempts').all();
    writeFileSync(
      join(dir, 'trace.json'),
      JSON.stringify(
        {
          id,
          scope: 'local HTTP fixture only',
          attempts: rows,
          receipts: db.prepare('SELECT * FROM receipts').all(),
        },
        null,
        2
      )
    );
  } finally {
    app.close();
    db.close();
  }
}
