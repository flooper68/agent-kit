// A per-turn stdio MCP server. Only the Worker has upstream credentials.
import { createInterface } from 'node:readline';
import { call } from './device.mjs';
const [message, selected] = process.argv.slice(2);
const providers = JSON.parse(selected);
const tools = [
  ['brain_search', 'Brain', 'brain.search', 'Search project knowledge'],
  ['jira_issue', 'Jira', 'jira.issue', 'Read a Jira issue by key'],
  [
    'github_release',
    'GitHub',
    'github.release',
    'Read the latest release for owner/repository',
  ],
  [
    'elevenlabs_voices',
    'ElevenLabs',
    'elevenlabs.voices',
    'List available voices',
  ],
].filter(([, provider]) => providers.includes(provider));
for await (const line of createInterface({ input: process.stdin })) {
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    continue;
  }
  if (req.id == null) continue;
  const reply = { jsonrpc: '2.0', id: req.id };
  try {
    if (req.method === 'initialize')
      reply.result = {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'agent-kit-environment', version: '1.0.0' },
      };
    else if (req.method === 'ping') reply.result = {};
    else if (req.method === 'tools/list')
      reply.result = {
        tools: tools.map(([name, , , description]) => ({
          name,
          description,
          inputSchema: {
            type: 'object',
            properties: { argument: { type: 'string', maxLength: 200 } },
            additionalProperties: false,
          },
        })),
      };
    else if (req.method === 'tools/call') {
      const tool = tools.find((t) => t[0] === req.params?.name);
      if (!tool) throw new Error('Unavailable');
      const data = await call({
        action: 'gateway',
        tool: tool[2],
        message,
        argument: req.params?.arguments?.argument ?? '',
      });
      reply.result = {
        content: [{ type: 'text', text: JSON.stringify(data.result) }],
      };
    } else reply.error = { code: -32601, message: 'Unsupported method' };
  } catch {
    reply.result = {
      isError: true,
      content: [
        { type: 'text', text: 'Operation refused or provider unavailable.' },
      ],
    };
  }
  console.log(JSON.stringify(reply));
}
