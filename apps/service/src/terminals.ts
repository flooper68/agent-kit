import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { WebSocket } from 'ws';
import type {
  CreateTerminal,
  Terminal,
  TerminalClientMessage,
  TerminalServerMessage,
} from '@agent-kit/protocol';
import { newId, UserError } from './common.ts';
import { noFolder } from './folders.ts';
import { agentEnv } from './system.ts';

const MAX_TERMINALS = 24;
const MAX_SCROLLBACK = 128 * 1024;
const MIN_COLS = 2;
const MAX_COLS = 500;
const MIN_ROWS = 2;
const MAX_ROWS = 200;

/**
 * Minimal POSIX PTY bridge run under python3 (available on macOS and Linux
 * without native Node addons so the service stays a single JS bundle).
 * fd 0 = terminal input, fd 1 = terminal output, fd 3 = JSON resize lines.
 */
const PTY_BRIDGE = `
import errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

shell = sys.argv[1]
cols = int(sys.argv[2])
rows = int(sys.argv[3])
shell_args = sys.argv[4:] or [shell, "-i"]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

pid = os.fork()
if pid == 0:
    os.close(master)
    os.setsid()
    try:
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    except OSError:
        pass
    os.dup2(slave, 0)
    os.dup2(slave, 1)
    os.dup2(slave, 2)
    if slave > 2:
        os.close(slave)
    try:
        os.close(3)
    except OSError:
        pass
    os.execvp(shell, shell_args)
    os._exit(127)

os.close(slave)
os.set_blocking(master, False)
os.set_blocking(0, False)
os.set_blocking(3, False)

stopping = False

def send_sig(sig):
    pgrps = {pid}
    try:
        fg = os.tcgetpgrp(master)
        if fg > 0:
            pgrps.add(fg)
    except OSError:
        pass
    for pg in pgrps:
        try:
            os.killpg(pg, sig)
        except ProcessLookupError:
            pass
        except OSError:
            pass

def on_stop(*_):
    global stopping
    stopping = True

signal.signal(signal.SIGTERM, on_stop)
signal.signal(signal.SIGHUP, on_stop)

ctrl_buf = b""
out_buf = bytearray()
stdin_open = True
ctrl_open = True
child_status = None

def handle_ctrl(line):
    try:
        msg = json.loads(line.decode("utf-8", "replace"))
        r = max(2, min(200, int(msg.get("rows", rows))))
        c = max(2, min(500, int(msg.get("cols", cols))))
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
        send_sig(signal.SIGWINCH)
    except Exception:
        pass

def write_stdout(data):
    view = memoryview(data)
    while view:
        try:
            n = os.write(1, view)
            if n <= 0:
                break
            view = view[n:]
        except BlockingIOError:
            select.select([], [1], [], 0.1)
        except OSError:
            break

try:
    while not stopping:
        rlist = [master]
        if stdin_open and len(out_buf) < 262144:
            rlist.append(0)
        if ctrl_open:
            rlist.append(3)
        wlist = [master] if out_buf else []
        try:
            rready, wready, _ = select.select(rlist, wlist, [], 0.15)
        except InterruptedError:
            continue
        if master in rready:
            eof = False
            try:
                data = os.read(master, 16384)
                if not data:
                    eof = True
                else:
                    write_stdout(data)
            except BlockingIOError:
                pass
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    pass
                else:
                    eof = True
            if eof:
                break
        if 0 in rready:
            try:
                data = os.read(0, 16384)
                if not data:
                    stdin_open = False
                    stopping = True
                    break
                out_buf.extend(data)
            except BlockingIOError:
                pass
            except OSError:
                stdin_open = False
                stopping = True
                break
        if master in wready and out_buf:
            try:
                n = os.write(master, out_buf)
                if n > 0:
                    del out_buf[:n]
            except BlockingIOError:
                pass
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    break
        if 3 in rready:
            try:
                data = os.read(3, 4096)
                if not data:
                    ctrl_open = False
                else:
                    ctrl_buf += data
                    while b"\\n" in ctrl_buf:
                        line, ctrl_buf = ctrl_buf.split(b"\\n", 1)
                        if line:
                            handle_ctrl(line)
            except BlockingIOError:
                pass
            except OSError:
                ctrl_open = False
        done, st = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            child_status = st
            while True:
                try:
                    data = os.read(master, 16384)
                    if not data:
                        break
                    write_stdout(data)
                except OSError:
                    break
            break
finally:
    if child_status is None:
        if stopping:
            send_sig(signal.SIGHUP)
            send_sig(signal.SIGTERM)
            deadline = time.monotonic() + 0.8
            while time.monotonic() < deadline:
                done, st = os.waitpid(pid, os.WNOHANG)
                if done == pid:
                    child_status = st
                    break
                time.sleep(0.02)
            if child_status is None:
                send_sig(signal.SIGKILL)
                try:
                    _, child_status = os.waitpid(pid, 0)
                except ChildProcessError:
                    pass
        else:
            # Shell closed PTY; wait briefly for its real exit status.
            deadline = time.monotonic() + 1.0
            while time.monotonic() < deadline:
                done, st = os.waitpid(pid, os.WNOHANG)
                if done == pid:
                    child_status = st
                    break
                time.sleep(0.01)
            if child_status is None:
                send_sig(signal.SIGHUP)
                send_sig(signal.SIGKILL)
                try:
                    _, child_status = os.waitpid(pid, 0)
                except ChildProcessError:
                    pass
    try:
        os.close(master)
    except OSError:
        pass

if child_status is not None:
    if os.WIFEXITED(child_status):
        sys.exit(os.WEXITSTATUS(child_status))
    if os.WIFSIGNALED(child_status):
        sys.exit(128 + os.WTERMSIG(child_status))
sys.exit(0)
`;

const clamp = (value: unknown, fallback: number, min: number, max: number) => {
  const n =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.round(value)
      : fallback;
  return Math.max(min, Math.min(max, n));
};

const fromHome = (path: string) =>
  path === '~'
    ? homedir()
    : path.startsWith('~/')
      ? join(homedir(), path.slice(2))
      : path;

const pickPython = () => {
  for (const candidate of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ])
    if (existsSync(candidate)) return candidate;
  return 'python3';
};

const pickShell = (): { shell: string; args: string[] } => {
  let userShell: string | undefined;
  try {
    userShell = userInfo().shell ?? undefined;
  } catch {
    userShell = undefined;
  }
  const candidates = [
    process.env.SHELL,
    userShell,
    '/bin/zsh',
    '/bin/bash',
    '/bin/sh',
  ];
  const shell = candidates.find((s) => s && existsSync(s)) ?? '/bin/sh';
  const name = basename(shell);
  // Login interactive shell on zsh/bash so macOS launchd inherits ~/.zprofile PATH.
  const args =
    name === 'zsh' || name === 'bash' ? [shell, '-l', '-i'] : [shell, '-i'];
  return { shell, args };
};

interface LiveTerminal {
  info: Terminal;
  child: ChildProcess;
  ctrl: Writable | null;
  buffer: string;
  sockets: Map<WebSocket, string>;
}

export type Terminals = ReturnType<typeof createTerminals>;

export function createTerminals(deps: {
  machine: () => string;
  folderOf: (threadId: string) => string | null;
  log?: (line: string) => void;
}) {
  const live = new Map<string, LiveTerminal>();
  let counter = 0;

  const send = (ws: WebSocket, msg: TerminalServerMessage) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  const broadcast = (t: LiveTerminal, msg: TerminalServerMessage) => {
    const raw = JSON.stringify(msg);
    for (const ws of t.sockets.keys())
      if (ws.readyState === WebSocket.OPEN) ws.send(raw);
  };

  const list = (thread?: string, folder?: string): Terminal[] => {
    const wantedFolder = folder ? resolve(fromHome(folder)) : undefined;
    return [...live.values()]
      .filter((t) => {
        if (thread !== undefined) return t.info.thread === thread;
        if (wantedFolder !== undefined)
          return !t.info.thread && t.info.folder === wantedFolder;
        return true;
      })
      .map((t) => ({ ...t.info }))
      .sort((a, b) => a.createdAt - b.createdAt);
  };

  const has = (id: string) => live.has(id);

  const create = (input: CreateTerminal): Terminal => {
    if (live.size >= MAX_TERMINALS)
      throw new UserError(
        `At most ${MAX_TERMINALS} terminals can be open on one machine at once.`,
        409
      );
    const thread =
      typeof input.thread === 'string' && input.thread.trim()
        ? input.thread.trim()
        : undefined;
    let threadFolder: string | null = null;
    if (thread) {
      threadFolder = deps.folderOf(thread);
      if (!threadFolder)
        throw new UserError('That thread does not exist on this machine.', 404);
    }
    const rawFolder =
      typeof input.folder === 'string' && input.folder.trim()
        ? fromHome(input.folder.trim())
        : (threadFolder ?? homedir());
    const folder = resolve(rawFolder);
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
      throw noFolder(folder, deps.machine());

    const cols = clamp(input.cols, 80, MIN_COLS, MAX_COLS);
    const rows = clamp(input.rows, 24, MIN_ROWS, MAX_ROWS);
    const id = newId('term');
    const title =
      typeof input.title === 'string' && input.title.trim()
        ? input.title.trim().slice(0, 60)
        : `Terminal ${++counter}`;
    const info: Terminal = {
      id,
      ...(thread && { thread }),
      folder,
      title,
      cols,
      rows,
      running: true,
      exitCode: null,
      createdAt: Date.now(),
    };

    const { shell, args } = pickShell();
    const env = {
      ...agentEnv(),
      SHELL: shell,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'AgentKit',
    };
    const child = spawn(
      pickPython(),
      ['-u', '-c', PTY_BRIDGE, shell, String(cols), String(rows), ...args],
      {
        cwd: folder,
        env,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      }
    );

    const ctrl = (child.stdio[3] as Writable | null) ?? null;
    // Prevent unhandled EPIPE from crashing the service when the PTY exits mid-write.
    child.stdin?.on('error', () => {});
    ctrl?.on('error', () => {});

    const entry: LiveTerminal = {
      info,
      child,
      ctrl,
      buffer: '',
      sockets: new Map(),
    };
    live.set(id, entry);

    const push = (data: string) => {
      if (!data) return;
      entry.buffer += data;
      if (entry.buffer.length > MAX_SCROLLBACK)
        entry.buffer = entry.buffer.slice(-MAX_SCROLLBACK);
      broadcast(entry, { type: 'output', data });
    };

    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk: Buffer) => push(outDec.write(chunk)));
    child.stdout?.on('end', () => push(outDec.end()));
    child.stderr?.on('data', (chunk: Buffer) => push(errDec.write(chunk)));
    child.stderr?.on('end', () => push(errDec.end()));

    let finished = false;
    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      entry.info.running = false;
      entry.info.exitCode = code;
      broadcast(entry, { type: 'exit', code });
    };
    child.on('error', (error) => {
      deps.log?.(`terminal ${id} failed: ${error.message}`);
      finish(1);
    });
    child.on('close', (code) => finish(code));

    return { ...info };
  };

  const write = (t: LiveTerminal, data: string) => {
    if (!t.info.running || !t.child.stdin?.writable) return;
    t.child.stdin.write(data);
  };

  const resize = (t: LiveTerminal, cols: number, rows: number) => {
    const c = clamp(cols, t.info.cols, MIN_COLS, MAX_COLS);
    const r = clamp(rows, t.info.rows, MIN_ROWS, MAX_ROWS);
    t.info.cols = c;
    t.info.rows = r;
    if (t.info.running && t.ctrl?.writable)
      t.ctrl.write(`${JSON.stringify({ cols: c, rows: r })}\n`);
  };

  const attach = (id: string, ws: WebSocket, deviceId: string) => {
    const t = live.get(id);
    if (!t) return ws.close(1008, 'Terminal not found.');
    t.sockets.set(ws, deviceId);
    if (t.buffer) send(ws, { type: 'output', data: t.buffer });
    if (!t.info.running) send(ws, { type: 'exit', code: t.info.exitCode });

    let alive = true;
    ws.on('pong', () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15_000);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as TerminalClientMessage;
        if (msg.type === 'input' && typeof msg.data === 'string')
          write(t, msg.data);
        else if (
          msg.type === 'resize' &&
          typeof msg.cols === 'number' &&
          typeof msg.rows === 'number'
        )
          resize(t, msg.cols, msg.rows);
      } catch {
        // Ignore malformed frames.
      }
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(ping);
      t.sockets.delete(ws);
    });
  };

  const clear = (id: string) => {
    const t = live.get(id);
    if (!t) throw new UserError('There is no such terminal here.', 404);
    t.buffer = '';
  };

  const killEntry = (t: LiveTerminal) => {
    for (const ws of t.sockets.keys()) ws.close(1000, 'Terminal closed.');
    t.sockets.clear();
    if (t.info.running) {
      t.info.running = false;
      try {
        t.child.stdin?.end();
      } catch {
        // Ignore.
      }
      try {
        t.child.kill('SIGTERM');
      } catch {
        // Ignore.
      }
      const killer = setTimeout(() => {
        try {
          if (t.child.exitCode === null) t.child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
      }, 1500);
      killer.unref();
    }
  };

  const close = (id: string) => {
    const t = live.get(id);
    if (!t) return;
    live.delete(id);
    killEntry(t);
  };

  const closeForThread = (threadId: string) => {
    for (const t of [...live.values()]) {
      if (t.info.thread !== threadId) continue;
      live.delete(t.info.id);
      killEntry(t);
    }
  };

  const disconnect = (deviceId: string) => {
    for (const t of live.values())
      for (const [ws, id] of t.sockets) if (id === deviceId) ws.terminate();
  };

  const closeAll = () => {
    for (const t of [...live.values()]) {
      live.delete(t.info.id);
      killEntry(t);
    }
  };

  return {
    list,
    has,
    create,
    attach,
    clear,
    close,
    closeForThread,
    disconnect,
    closeAll,
  };
}
