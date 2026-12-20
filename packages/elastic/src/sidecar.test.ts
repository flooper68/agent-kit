import { afterEach, describe, expect, it } from 'vitest';
import type { DriverCapabilities } from '@agent-kit/protocol';
import { createSidecarClient, type ElasticSidecarClient } from './client.ts';
import type { ElasticDriver } from './driver.ts';

const clients: ElasticSidecarClient[] = [];

afterEach(async () => {
  while (clients.length) await clients.pop()!.close();
});

const MOCK_CAPS: DriverCapabilities = {
  kinds: ['scalable'],
  environmentKind: 'dockerfile',
  buildLocalImage: true,
  sleep: false,
  hibernate: false,
  persistentDisk: false,
  browseFolders: false,
  adoptExisting: false,
  networkPolicy: true,
  proxyInjection: true,
  gpu: false,
  websocket: true,
  wakeTimeoutSec: 30,
};

describe('ElasticSidecarClient', () => {
  it('dispatches RPCs and streams buildImage logs in in-process mode', async () => {
    const mockDriver: ElasticDriver = {
      id: 'mock',
      name: 'Mock Driver',
      capabilities: MOCK_CAPS,
      async probe() {
        return {
          id: 'mock',
          name: 'Mock Driver',
          ok: true,
          capabilities: MOCK_CAPS,
        };
      },
      async buildImage(_req, onLog) {
        onLog('Step 1/2 : FROM node:24');
        onLog('Step 2/2 : USER node');
        return { imageTag: 'agent-kit-worker:mock' };
      },
      async ensurePoolProxy() {
        throw new Error('unused');
      },
      async removePoolProxy() {},
      async create() {
        throw new Error('unused');
      },
      async destroy() {},
      async inspect() {
        return { state: 'running' };
      },
      async list() {
        return [];
      },
      async logs() {
        return 'ok';
      },
      async sleep() {},
      async wake(externalId) {
        return {
          externalId,
          workerUrl: 'http://127.0.0.1:4780',
          wsUrl: 'ws://127.0.0.1:4780/ws',
        };
      },
      async deleteDisk() {},
    };

    const client = createSidecarClient({ drivers: [mockDriver] });
    clients.push(client);

    const all = await client.probeAll();
    expect(all).toHaveLength(1);
    expect(all[0]!.id).toBe('mock');

    const lines: string[] = [];
    const built = await client.buildImage('mock', {}, (l) => lines.push(l));
    expect(built.imageTag).toBe('agent-kit-worker:mock');
    expect(lines).toEqual(['Step 1/2 : FROM node:24', 'Step 2/2 : USER node']);

    await client.sleep('mock', 'ext-1');
    const woken = await client.wake('mock', 'ext-1');
    expect(woken.externalId).toBe('ext-1');
    await client.deleteDisk('mock', 'disk-1');

    // Driver without optional Managed hooks returns clean RPC errors.
    const minimalClient = createSidecarClient({
      drivers: [
        {
          ...mockDriver,
          id: 'minimal',
          sleep: undefined,
          wake: undefined,
          deleteDisk: undefined,
        },
      ],
    });
    clients.push(minimalClient);
    await expect(minimalClient.sleep('minimal', 'x')).rejects.toThrow(
      /does not support sleep/
    );
    await expect(minimalClient.wake('minimal', 'x')).rejects.toThrow(
      /does not support wake/
    );
    await expect(minimalClient.deleteDisk('minimal', 'x')).rejects.toThrow(
      /does not support deleteDisk/
    );
  });

  it('spawns the real sidecar over Node IPC, probes registered drivers, and shuts down cleanly', async () => {
    const client = createSidecarClient();
    clients.push(client);

    const all = await client.probeAll();
    const ids = all.map((d) => d.id).sort();
    expect(ids).toEqual(['cloudflare', 'docker', 'k8s']);

    // Unknown driver returns a clean RPC error without crashing the sidecar.
    await expect(client.probe('nonexistent')).rejects.toThrow(
      /Unknown elastic driver/
    );

    // Sidecar remains healthy after an error.
    const again = await client.probeAll();
    expect(again).toHaveLength(3);
  });

  it('cleanly cancels startup if close() is called before sidecar becomes ready', async () => {
    const client = createSidecarClient();
    const pendingProbe = client.probeAll();
    await client.close();
    await expect(pendingProbe).rejects.toThrow(/shutting down|closed|exited/i);
  });
});
