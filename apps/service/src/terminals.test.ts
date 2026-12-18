import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  WS_PROTOCOL,
  type Terminal,
  type TerminalServerMessage,
  type Thread,
} from '@agent-kit/protocol';
import { call, home, service } from './harness.ts';

const connect = (id: string, token = service.auth.localToken) =>
  new Promise<{
    ws: WebSocket;
    output: () => string;
    exitCode: () => number | null | undefined;
  }>((resolve, reject) => {
    let buf = '';
    let code: number | null | undefined = undefined;
    const ws = new WebSocket(
      `ws://127.0.0.1:${service.port}/api/v1/terminals/${id}`,
      [WS_PROTOCOL, `token.${token}`]
    );
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as TerminalServerMessage;
      if (msg.type === 'output') buf += msg.data;
      if (msg.type === 'exit') code = msg.code;
    });
    ws.once('open', () =>
      resolve({ ws, output: () => buf, exitCode: () => code })
    );
    ws.once('error', reject);
  });

const waitFor = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for terminal condition.');
};

describe('terminals', () => {
  it('opens a shell in a thread folder, runs commands, resizes PTY, replays, clears, and closes', async () => {
    const thread = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'hi' },
    });
    const term = await call<Terminal>('POST', 'terminals', {
      thread: thread.id,
      cols: 90,
      rows: 30,
    });
    expect(term).toMatchObject({
      thread: thread.id,
      folder: home,
      cols: 90,
      rows: 30,
      running: true,
    });

    const listed = await call<{ terminals: Terminal[] }>(
      'GET',
      `terminals?thread=${thread.id}`
    );
    expect(listed.terminals.map((t) => t.id)).toEqual([term.id]);

    const first = await connect(term.id);
    first.ws.send(JSON.stringify({ type: 'resize', cols: 112, rows: 35 }));
    await new Promise((r) => setTimeout(r, 80));
    first.ws.send(
      JSON.stringify({
        type: 'input',
        data: 'echo READY_MARK_123 && pwd && stty size\n',
      })
    );
    await waitFor(
      () =>
        first.output().includes('READY_MARK_123') &&
        first.output().includes(home) &&
        first.output().includes('35 112')
    );
    first.ws.close();

    // Reconnecting replays the scrollback buffer.
    const second = await connect(term.id);
    await waitFor(() => second.output().includes('READY_MARK_123'));
    second.ws.close();

    // Clearing empties the replay buffer.
    await call('POST', `terminals/${term.id}/clear`);
    const third = await connect(term.id);
    await new Promise((r) => setTimeout(r, 150));
    expect(third.output()).not.toContain('READY_MARK_123');
    third.ws.close();

    // Closing deletes the terminal and ends its process.
    await call('DELETE', `terminals/${term.id}`);
    const after = await call<{ terminals: Terminal[] }>(
      'GET',
      `terminals?thread=${thread.id}`
    );
    expect(after.terminals).toEqual([]);
  });

  it('propagates non-zero shell exit codes and closes thread terminals when the thread is deleted', async () => {
    const thread = await call<Thread>('POST', 'threads', {
      agent: 'fake',
      folder: home,
      message: { text: 'hi' },
    });
    const exiting = await call<Terminal>('POST', 'terminals', {
      thread: thread.id,
    });
    const ws = await connect(exiting.id);
    ws.ws.send(JSON.stringify({ type: 'input', data: 'exit 42\n' }));
    await waitFor(() => ws.exitCode() !== undefined);
    expect(ws.exitCode()).toBe(42);
    ws.ws.close();

    // Deleting the thread closes all terminals attached to it.
    const live = await call<Terminal>('POST', 'terminals', {
      thread: thread.id,
    });
    expect(
      (
        await call<{ terminals: Terminal[] }>(
          'GET',
          `terminals?thread=${thread.id}`
        )
      ).terminals.map((t) => t.id)
    ).toEqual([exiting.id, live.id]);
    await call('DELETE', `threads/${thread.id}`);
    expect(
      (
        await call<{ terminals: Terminal[] }>(
          'GET',
          `terminals?thread=${thread.id}`
        )
      ).terminals
    ).toEqual([]);
  });

  it('supports folder-only terminals and rejects bad tokens, missing folders, and unknown threads', async () => {
    const t = await call<Terminal>('POST', 'terminals', { folder: home });
    expect(t.thread).toBeUndefined();
    expect(
      (
        await call<{ terminals: Terminal[] }>(
          'GET',
          `terminals?folder=${encodeURIComponent(home)}`
        )
      ).terminals.map((x) => x.id)
    ).toEqual([t.id]);

    // Bad WebSocket token and unknown terminal id are refused.
    await expect(connect(t.id, 'bad-token')).rejects.toThrow();
    await expect(connect('term_missing')).rejects.toThrow();

    await call('DELETE', `terminals/${t.id}`);

    // Missing folder, unknown thread (even with folder passed), and unknown clear are refused.
    await expect(
      call('POST', 'terminals', { folder: `${home}/does-not-exist` })
    ).rejects.toThrow();
    await expect(
      call('POST', 'terminals', { thread: 't_missing', folder: home })
    ).rejects.toThrow();
    await expect(
      call('POST', 'terminals/term_missing/clear')
    ).rejects.toThrow();
  });
});
