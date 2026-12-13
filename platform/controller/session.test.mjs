import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEvent, nativeArgs } from './session.mjs';
test('Claude preview excludes reasoning and tracks cache usage', () => {
  const r = { body: '' };
  decodeEvent(
    'Claude Code',
    {
      type: 'stream_event',
      event: { delta: { type: 'thinking_delta', thinking: 'private' } },
    },
    r
  );
  assert.equal(r.body, '');
  decodeEvent(
    'Claude Code',
    {
      type: 'stream_event',
      event: { delta: { type: 'text_delta', text: 'Hi' } },
    },
    r
  );
  assert.equal(r.body, 'Hi');
  decodeEvent(
    'Claude Code',
    {
      type: 'result',
      result: 'Hi!',
      usage: { input_tokens: 10, cache_read_input_tokens: 4, output_tokens: 2 },
    },
    r
  );
  assert.equal(r.input, 14);
  assert.equal(r.body, 'Hi!');
});
test('resume always targets a stored thread and never the most recent session', () => {
  const id = '12345678-4321-1234-1234-123456789012';
  assert.ok(nativeArgs('Claude Code', id).includes(id));
  assert.ok(nativeArgs('Codex', id).includes(id));
  assert.throws(() => nativeArgs('Codex', '--last'));
});
test('Codex validates coding effort and preserves read-only defaults', () => {
  for (const effort of ['invalid', '', undefined, null])
    assert.throws(
      () => nativeArgs('Codex', null, false, { effort }),
      /Invalid Codex reasoning effort/
    );
  const coding = nativeArgs('Codex', null, false, { effort: 'medium' });
  assert.ok(coding.includes('model_reasoning_effort="medium"'));
  assert.equal(coding[coding.indexOf('--sandbox') + 1], 'workspace-write');
  const chat = nativeArgs('Codex', null, true);
  assert.ok(chat.includes('model_reasoning_effort="low"'));
  assert.equal(chat[chat.indexOf('--sandbox') + 1], 'read-only');
  assert.deepEqual(chat.slice(chat.indexOf('--disable'), chat.indexOf('--disable') + 2), [
    '--disable',
    'shell_tool',
  ]);
});
test('Codex coding resume uses the explicit session ID', () => {
  const id = '12345678-4321-1234-1234-123456789012';
  const args = nativeArgs('Codex', id, false, { effort: 'medium' });
  assert.deepEqual(args.slice(-3), ['resume', id, '-']);
});
test('optional adapters parse synthetic receipts without invoking either provider', () => {
  const id = '12345678-4321-1234-1234-123456789012';
  const a = { body: '' },
    b = { body: '' };
  decodeEvent(
    'Antigravity',
    {
      event: 'result',
      result: {
        conversation_id: id,
        response: 'Reviewed',
        usage: { input_tokens: 26, output_tokens: 2 },
      },
    },
    a
  );
  decodeEvent('Pi', { type: 'session', id }, b);
  decodeEvent(
    'Pi',
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Approved' }],
        usage: { input: 20, cacheRead: 6, output: 2 },
      },
    },
    b
  );
  assert.equal(a.input, b.input);
  assert.equal(b.body, 'Approved');
  assert.equal(a.session, b.session);
  assert.ok(nativeArgs('Pi', id).includes('--no-tools'));
  assert.ok(nativeArgs('Antigravity', id).includes('--conversation'));
});

test('only Chat receives the setup allowlist and multi-step budget', () => {
  const plain = nativeArgs('Claude Code', null);
  const chat = nativeArgs('Claude Code', null, true);
  assert.equal(plain.includes('--allowedTools'), false);
  assert.equal(plain[plain.indexOf('--max-turns') + 1], '1');
  assert.equal(chat[chat.indexOf('--tools') + 1], '');
  assert.ok(
    chat[chat.indexOf('--allowedTools') + 1].includes(
      'mcp__agentkit__create_environment'
    )
  );
  assert.equal(chat[chat.indexOf('--max-turns') + 1], '12');
});
