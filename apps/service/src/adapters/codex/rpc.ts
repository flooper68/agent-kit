import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { agentEnv } from '../../system.ts';
import type { RequestId } from './protocol/RequestId.ts';

// A client for `codex app-server`: one JSON object per line in each direction.

export interface Incoming {
  id?: RequestId;
  method: string;
  params: Record<string, unknown>;
}

export class RpcError extends Error {}

export type Rpc = ReturnType<typeof startRpc>;

export function startRpc(
  path: string,
  args: string[],
  onMessage: (message: Incoming) => void,
  onExit: (reason: string) => void
) {
  const child = spawn(path, args, { env: agentEnv() });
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
    end(errors.trim() || `Codex ended with code ${code}.`)
  );
  child.stdin.on('error', () => {});
  child.stderr.on('data', (data) => {
    errors = `${errors}${data}`.slice(-1_000);
  });

  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify(message)}\n`);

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
    call: <T>(method: string, params: object = {}, timeout = 60_000) =>
      new Promise<T>((resolve, reject) => {
        if (ended) return reject(new Error('Codex is not running.'));
        const id = ++count;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`Codex did not answer ${method} in time.`));
        }, timeout);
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
    notify: (method: string) => write({ method }),
    answer: (id: RequestId, result: unknown) => write({ id, result }),
    refuse: (id: RequestId, message: string) =>
      write({ id, error: { code: -32601, message } }),
    kill: () => child.kill(),
  };
}
