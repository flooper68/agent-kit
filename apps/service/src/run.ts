import { statSync, truncateSync } from 'node:fs';
import { createFakeAdapter } from './adapters/fake.ts';
import { realAdapters } from './adapters/index.ts';
import { startService } from './service.ts';
import { findAddress } from './tailscale.ts';
import {
  createKeepAwake,
  logFile,
  machineName,
  serviceHome,
  servicePort,
} from './system.ts';

const MAX_LOG = 10_000_000;

const log = (line: string) =>
  console.log(`${new Date().toISOString()} ${line}`);

/** Runs the service in this process until it is told to stop. */
export async function runService() {
  try {
    if (statSync(logFile()).size > MAX_LOG) truncateSync(logFile());
  } catch {
    // There is no log yet.
  }
  const service = await startService({
    home: serviceHome(),
    port: servicePort(),
    machineName: machineName(),
    // A scripted agent in place of the real ones, for tests and for working on the app.
    adapters: process.env.AGENT_KIT_FAKE
      ? [createFakeAdapter({ stepMs: 40 })]
      : realAdapters,
    onWorking: createKeepAwake(log),
    findAddress,
    log,
  });
  log(`Agent Kit listens on 127.0.0.1:${service.port}`);

  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      log(`${signal}: stopping`);
      setTimeout(() => process.exit(1), 5_000).unref();
      void service.close().then(() => process.exit(0));
    });
}
