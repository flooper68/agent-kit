import { createFakeAdapter } from './adapters/fake.ts';
import { realAdapters } from './adapters/index.ts';
import { startService } from './service.ts';
import {
  createKeepAwake,
  machineName,
  serviceHome,
  servicePort,
} from './system.ts';

const log = (line: string) =>
  console.log(`${new Date().toISOString()} ${line}`);

// A scripted agent in place of the real ones, for tests and for working on the app.
const adapters = process.env.AGENT_KIT_FAKE
  ? [createFakeAdapter({ stepMs: 40 })]
  : realAdapters;

const service = await startService({
  home: serviceHome(),
  port: servicePort(),
  machineName: machineName(),
  adapters,
  onWorking: createKeepAwake(log),
  log,
});
log(`Agent Kit listens on 127.0.0.1:${service.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    log(`${signal}: stopping`);
    setTimeout(() => process.exit(1), 5_000).unref();
    void service.close().then(() => process.exit(0));
  });
