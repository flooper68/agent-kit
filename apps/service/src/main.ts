import { createFakeAdapter } from './adapters/fake.ts';
import type { AgentAdapter } from './adapters/types.ts';
import { startService } from './service.ts';
import {
  createKeepAwake,
  machineName,
  serviceHome,
  servicePort,
} from './system.ts';

const log = (line: string) =>
  console.log(`${new Date().toISOString()} ${line}`);

const adapters: AgentAdapter[] = [];
if (process.env.AGENT_KIT_FAKE)
  adapters.push(createFakeAdapter({ stepMs: 40 }));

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
