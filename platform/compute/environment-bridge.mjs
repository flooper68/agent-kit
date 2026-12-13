// Stdio MCP transport for one approved Chat turn. In the cloud, the private
// HTTP interceptor supplies the turn ID. On a controller, the device signs it.
import { createInterface } from 'node:readline';
const message = process.argv[2];
async function rpc(data) {
  if (message) {
    const { call } = await import('../controller/device.mjs');
    return call({ action: 'environment', message, request: data });
  }
  const response = await fetch('http://agentkit.internal/tools', {
    method: 'POST',
    redirect: 'error',
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(240000),
  });
  if (!response.ok) throw Error();
  return response.json();
}
for await (const line of createInterface({ input: process.stdin })) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    continue;
  }
  if (req?.id == null) continue;
  const reply = { jsonrpc: '2.0', id: req.id };
  try {
    if (req.method === 'initialize')
      reply.result = {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'agentkit', version: '1.0.0' },
      };
    else if (req.method === 'ping') reply.result = {};
    else if (req.method === 'tools/list' || req.method === 'tools/call')
      reply.result = await rpc({
        method: req.method,
        name: req.params?.name,
        arguments: req.params?.arguments,
      });
    else reply.error = { code: -32601, message: 'Unsupported method' };
  } catch {
    reply.error = {
      code: -32603,
      message: 'Environment tools unavailable or authorization expired.',
    };
  }
  console.log(JSON.stringify(reply));
}
