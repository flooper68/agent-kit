import { createInterface } from 'node:readline';
import { message } from './common.ts';
import { control } from './control.ts';
import { THREAD_ENV } from './system.ts';

// Lets programs that are no thread use Agent Kit: over MCP, or with a command.
// Inside a thread it is that thread that asks.

interface Reply {
  result?: {
    content?: { text: string }[];
    isError?: boolean;
    _meta?: { 'agent-kit'?: { ref: string; working: boolean } };
  };
}

const ask = async (client: string, request: object) =>
  (
    await control<{ answer: Reply | null }>('POST', 'outside', {
      client,
      thread: process.env[THREAD_ENV],
      folder: process.cwd(),
      request,
    })
  ).answer;

/** One JSON message per line, in and out, as MCP wants it. */
export const bridge = async () => {
  let client = '';
  const answer = async (line: string) => {
    let id: unknown = null;
    try {
      const request = JSON.parse(line) as {
        id?: unknown;
        params?: { clientInfo?: { title?: string; name?: string } };
      };
      id = request.id;
      const info = request.params?.clientInfo;
      client = info?.title ?? info?.name ?? client;
      return await ask(client, request);
    } catch (error) {
      // Notifications get no answer, not even a bad one.
      if (id === undefined) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: message(error) },
      };
    }
  };
  for await (const line of createInterface({ input: process.stdin }))
    if (line.trim())
      // Not awaited: a call that waits must not hold up the others.
      void answer(line).then((reply) => {
        if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
      });
};

export interface ThreadOptions {
  wait?: boolean;
  messages?: string;
  [option: string]: string | string[] | boolean | undefined;
}

/** Runs one of the agents' tools and prints what it says. */
export const threadCommand = async (
  tool: string,
  input: object,
  { wait, messages, ...options }: ThreadOptions
) => {
  const run = async (name: string, args: object) => {
    const reply = await ask('A terminal', {
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    const text = reply?.result?.content?.[0]?.text ?? '';
    if (reply?.result?.isError) throw new Error(text);
    return { text, about: reply?.result?._meta?.['agent-kit'] };
  };
  const count = messages ? { messages: Number(messages) } : {};
  let { text, about } = await run(tool, { ...input, ...options, ...count });
  // The text tells agents how to wait. For a person it is enough to know the thread.
  if (tool !== 'thread_read') text = text.replace(/ ?You get no message.*/, '');
  if (!wait || !about) return console.log(text.trim());
  if (tool !== 'thread_read') console.error(text.trim());
  const { ref: thread } = about;
  do
    ({ text, about } = await run('thread_read', {
      thread,
      messages: 1,
      ...count,
      wait: 50,
    }));
  while (about?.working);
  console.log(text);
};
