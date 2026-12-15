import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { agentEnv } from '../system.ts';

// JSON-RPC with an agent's process: one JSON object per line in each direction.

export type RequestId = string | number;

export interface Incoming {
  id?: RequestId;
  method: string;
  params: Record<string, unknown>;
}

export class RpcError extends Error {}

interface Program {
  /** How the agent is called in an error. */
  name: string;
  path: string;
  args: string[];
  /** What the owner adds to the environment. */
  env: Record<string, string>;
  cwd?: string;
}

export type Rpc = ReturnType<typeof startRpc>;

export function startRpc(
  { name, path, args, env, cwd }: Program,
  onMessage: (message: Incoming) => void,
  onExit: (reason: string) => void
) {
  const child = spawn(path, args, { cwd, env: { ...agentEnv(), ...env } });
  const waiting = new Map<
    RequestId,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let count = 0;
  let errors = '';
  let ended = false;

  const end = (reason: string) => {
    if (ended) return;
    ended = true;
    for (const { reject } of waiting.values()) reject(new Error(reason));
    waiting.clear();
    onExit(reason);
  };
  child.on('error', (error) => end(error.message));
  child.on('close', (code) =>
    end(errors.trim() || `${name} ended with code ${code}.`)
  );
  child.stdin.on('error', () => {});
  child.stderr.on('data', (data) => {
    errors = `${errors}${data}`.slice(-1_000);
  });

  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  createInterface({ input: child.stdout }).on('line', (line) => {
    let message: Partial<Incoming> & {
      result?: unknown;
      error?: { message: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method)
      return onMessage({ params: {}, ...message } as Incoming);
    const request = waiting.get(message.id!);
    if (!request) return;
    waiting.delete(message.id!);
    if (message.error) request.reject(new RpcError(message.error.message));
    else request.resolve(message.result);
  });

  return {
    /** `timeout` 0 waits for as long as it takes. */
    call: <T>(method: string, params: object = {}, timeout = 60_000) =>
      new Promise<T>((resolve, reject) => {
        if (ended) return reject(new Error(`${name} is not running.`));
        const id = ++count;
        const timer = timeout
          ? setTimeout(() => {
              waiting.delete(id);
              reject(new Error(`${name} did not answer ${method} in time.`));
            }, timeout)
          : undefined;
        waiting.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value as T);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        write({ id, method, params });
      }),
    notify: (method: string, params?: object) => write({ method, params }),
    answer: (id: RequestId, result: unknown) => write({ id, result }),
    refuse: (id: RequestId, message: string) =>
      write({ id, error: { code: -32601, message } }),
    pid: () => child.pid,
    /** With a reason, those who wait hear it at once. A program that hangs may not hear TERM. */
    kill: (reason?: string) => {
      if (reason) end(reason);
      child.kill();
      const hard = setTimeout(() => child.kill('SIGKILL'), 3_000);
      hard.unref();
      child.once('exit', () => clearTimeout(hard));
    },
  };
}
