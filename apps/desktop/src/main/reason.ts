import { lookup } from 'node:dns/promises';

/**
 * Why a machine does not answer, asked once when Diagnostics opens. The window
 * only sees that a request failed. Here the kinds of failure can be told apart.
 */
export type Reason = 'name' | 'silent' | 'refused' | 'other' | 'answers';

const LOCAL = ['127.0.0.1', 'localhost', '[::1]'];

export async function reasonOf(address: string): Promise<Reason> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return 'name';
  }
  if (!LOCAL.includes(url.hostname))
    try {
      await lookup(url.hostname);
    } catch {
      return 'name';
    }
  try {
    const answer = await fetch(new URL('/api/v1/machine', url), {
      signal: AbortSignal.timeout(5000),
    });
    // Ours answers in JSON, also when it refuses.
    const type = answer.headers.get('content-type') ?? '';
    return type.includes('application/json') ? 'answers' : 'other';
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === 'ECONNREFUSED') return 'refused';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'name';
    return 'silent';
  }
}
