import { useCallback, useEffect, useState } from 'react';
import type {
  EgressAuditEntry,
  EgressRule,
  ElasticDriverInfo,
  ElasticInstance,
  ElasticKind,
  ElasticMachine,
  PermissionLevel,
} from '@agent-kit/protocol';
import {
  Activity,
  Box,
  ChevronRight,
  Hammer,
  HardDrive,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { Client } from './client.ts';
import { useSignal } from './hooks.ts';
import {
  Button,
  Field,
  IconButton,
  Input,
  Segments,
  Spin,
  TextArea,
  Toggle,
} from './ui.tsx';
import { agentName, brief, count, dayAndTime, PERMISSIONS } from './words.ts';

// Settings UI for Elastic (Scalable) Machines: fleet list section, creation form,
// and 3-tab drill-in (Overview, Environment & Egress, Activity & Audit).

export interface ElasticTarget {
  client: Client;
  machine: ElasticMachine;
}

const DRIVER_LABEL: Record<string, string> = {
  docker: 'Docker',
  k8s: 'Kubernetes',
  kubernetes: 'Kubernetes',
  cloudflare: 'Cloudflare Containers',
};

const CLOUDFLARE_TIER_OPTIONS = [
  { key: 'lite', text: 'Lite (256 MB · 2 GB disk)', diskGb: 2 },
  { key: 'basic', text: 'Basic (1 GB · 4 GB disk)', diskGb: 4 },
  { key: 'standard-1', text: 'Standard-1 (4 GB · 8 GB disk)', diskGb: 8 },
  { key: 'standard-2', text: 'Standard-2 (6 GB · 12 GB disk)', diskGb: 12 },
  { key: 'standard-3', text: 'Standard-3 (8 GB · 16 GB disk)', diskGb: 16 },
  { key: 'standard-4', text: 'Standard-4 (12 GB · 20 GB disk)', diskGb: 20 },
];

const cloudflareTierDiskGb = (tier: string): number =>
  CLOUDFLARE_TIER_OPTIONS.find((t) => t.key === tier)?.diskGb ?? 8;

const PHASE_LABEL: Record<string, string> = {
  queued: 'Queued',
  creating: 'Creating container',
  waking: 'Waking…',
  restoring: 'Restoring session',
  booting: 'Booting worker',
  connecting: 'Connecting',
  running: 'Running',
  sleeping: 'Paused',
  destroying: 'Stopping',
  destroyed: 'Stopped',
  failed: 'Failed',
};

const isWakingState = (state?: ElasticInstance['state']) =>
  state === 'queued' ||
  state === 'creating' ||
  state === 'waking' ||
  state === 'restoring' ||
  state === 'booting' ||
  state === 'connecting';

const driverTitle = (id: string) => DRIVER_LABEL[id] ?? id;

const isLiveState = (state: ElasticInstance['state']) =>
  state !== 'destroyed' && state !== 'failed' && state !== 'sleeping';

const parseEnvLines = (raw: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1);
    if (key) out[key] = val;
  }
  return out;
};

const formatEnvLines = (env: Record<string, string>): string =>
  Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

const newSecretKey = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

interface UsageResponse {
  summary: {
    turns: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
  };
  history: {
    id: string;
    threadId: string | null;
    agent: string;
    model: string | null;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    recordedAt: number;
  }[];
}

const fleetFetchInFlight = new WeakSet<Client>();

function useElasticFleetSync(clients: Client[]) {
  const capable = clients.filter(
    (c) => c.state === 'online' && c.machine?.elastic
  );
  const [, bump] = useState(0);
  useEffect(() => {
    const unsubs = capable.map((c) =>
      c.elasticChanged.subscribe(() => bump((n) => n + 1))
    );
    return () => {
      for (const u of unsubs) u();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capable.map((c) => c.connection.id).join()]);

  // Trigger a single initial REST fetch per client when elasticMachines map starts empty.
  useEffect(() => {
    for (const c of capable) {
      if (
        c.elasticMachines.size === 0 &&
        (c.machine?.elasticMachines?.length ?? 0) > 0 &&
        !fleetFetchInFlight.has(c)
      ) {
        fleetFetchInFlight.add(c);
        void c
          .call<{ machines: ElasticMachine[] }>('GET', 'elastic/machines')
          .then(({ machines }) => {
            for (const m of machines) c.elasticMachines.set(m.id, m);
            c.elasticChanged.bump();
          })
          .catch(() => {})
          .finally(() => fleetFetchInFlight.delete(c));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    capable
      .map(
        (c) => `${c.connection.id}:${c.machine?.elasticMachines?.length ?? 0}`
      )
      .join(),
  ]);

  return capable;
}

/** Fleet list section for persistent Managed Machines in Settings → Machines. */
export function ManagedMachinesSection({
  clients,
  onAdd,
  onOpen,
}: {
  clients: Client[];
  onAdd: (host?: Client) => void;
  onOpen: (target: ElasticTarget) => void;
}) {
  const capable = useElasticFleetSync(clients);
  if (!capable.length) return null;

  const rows: {
    client: Client;
    machine: ElasticMachine;
    inst?: ElasticInstance;
  }[] = [];
  for (const client of capable) {
    for (const machine of client.elasticMachines.values()) {
      if (machine.kind !== 'managed') continue;
      rows.push({
        client,
        machine,
        inst: client.elasticInstanceForMachine(machine.id),
      });
    }
  }
  rows.sort((a, b) => a.machine.name.localeCompare(b.machine.name));

  return (
    <section className="mt-5 flex flex-col gap-2" aria-label="Managed machines">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex flex-col">
          <h3 className="text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
            Managed machines
          </h3>
        </div>
        <Button small kind="second" onClick={() => onAdd(capable[0])}>
          <Plus size={13} strokeWidth={1.75} />
          Add managed machine
        </Button>
      </div>
      {rows.length === 0 ? (
        <div className="card flex items-center justify-between gap-4 px-3.5 py-3">
          <div className="flex items-center gap-2.5">
            <Server
              size={16}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <div className="flex flex-col">
              <span className="font-medium">No managed machines yet</span>
              <span className="text-xs text-muted-foreground">
                Persistent Docker or Kubernetes machines with storage that pause
                when idle and wake automatically on demand.
              </span>
            </div>
          </div>
          <Button small kind="second" onClick={() => onAdd(capable[0])}>
            Set up
          </Button>
        </div>
      ) : (
        <ul className="card">
          {rows.map(({ client, machine, inst }) => {
            const agents = machine.providers.length
              ? machine.providers.map((p) => agentName(p.kind)).join(', ')
              : 'Claude';
            const egressWord =
              machine.network.egressMode === 'allowlist'
                ? 'Proxy allowlist'
                : 'Open egress';
            const diskWord = `${machine.limits.diskGb ?? 10} GB disk`;
            const meta = [
              driverTitle(machine.driver),
              capable.length > 1 && `on ${client.name}`,
              agents,
              diskWord,
              egressWord,
              machine.limits.keepAwake ? 'Keep awake' : null,
            ]
              .filter(Boolean)
              .join(' · ');
            const state = inst?.phase ?? inst?.state;
            const running = state === 'running';
            const waking = isWakingState(state);
            const stopping = state === 'destroying';
            const paused = state === 'sleeping';
            const failed = state === 'failed';
            const statusText = waking
              ? (PHASE_LABEL[state!] ?? 'Waking…')
              : stopping
                ? 'Stopping…'
                : running
                  ? 'Running'
                  : paused
                    ? 'Paused'
                    : failed
                      ? 'Failed'
                      : 'Ready';
            return (
              <li
                key={`${client.connection.id}:${machine.id}`}
                className="border-t first:border-t-0"
              >
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/40"
                  onClick={() => onOpen({ client, machine })}
                >
                  <Server
                    size={16}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{machine.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {meta}
                    </span>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    {waking || stopping ? (
                      <Spin size={11} />
                    ) : (
                      <i
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${
                          running
                            ? 'bg-success'
                            : failed
                              ? 'bg-destructive'
                              : 'border-[1.5px] border-muted-foreground'
                        }`}
                      />
                    )}
                    {statusText}
                  </span>
                  <ChevronRight
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Fleet list section rendered under Physical Machines in Settings → Machines. */
export function ScalableMachinesSection({
  clients,
  onAdd,
  onOpen,
}: {
  clients: Client[];
  onAdd: (host?: Client) => void;
  onOpen: (target: ElasticTarget) => void;
}) {
  const capable = useElasticFleetSync(clients);
  if (!capable.length) return null;

  const rows: {
    client: Client;
    machine: ElasticMachine;
    active: number;
  }[] = [];
  for (const client of capable) {
    const instances = [...client.elasticInstances.values()];
    for (const machine of client.elasticMachines.values()) {
      if (machine.kind === 'managed') continue;
      const active = instances.filter(
        (i) => i.machineId === machine.id && isLiveState(i.state)
      ).length;
      rows.push({ client, machine, active });
    }
  }
  rows.sort((a, b) => a.machine.name.localeCompare(b.machine.name));

  return (
    <section
      className="mt-5 flex flex-col gap-2"
      aria-label="Scalable machines"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <div className="flex flex-col">
          <h3 className="text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
            Scalable machines
          </h3>
        </div>
        <Button small kind="second" onClick={() => onAdd(capable[0])}>
          <Plus size={13} strokeWidth={1.75} />
          Add scalable machine
        </Button>
      </div>
      {rows.length === 0 ? (
        <div className="card flex items-center justify-between gap-4 px-3.5 py-3">
          <div className="flex items-center gap-2.5">
            <Box
              size={16}
              strokeWidth={1.75}
              className="shrink-0 text-muted-foreground"
            />
            <div className="flex flex-col">
              <span className="font-medium">No scalable machines yet</span>
              <span className="text-xs text-muted-foreground">
                Spin up isolated Docker, Kubernetes, or Cloudflare agent
                containers on demand with secretless egress proxy credentials.
              </span>
            </div>
          </div>
          <Button small kind="second" onClick={() => onAdd(capable[0])}>
            Set up
          </Button>
        </div>
      ) : (
        <ul className="card">
          {rows.map(({ client, machine, active }) => {
            const agents = machine.providers.length
              ? machine.providers.map((p) => agentName(p.kind)).join(', ')
              : 'Claude';
            const egressWord =
              machine.network.egressMode === 'allowlist'
                ? 'Proxy allowlist'
                : 'Open egress';
            const meta = [
              driverTitle(machine.driver),
              capable.length > 1 && `on ${client.name}`,
              agents,
              egressWord,
              `${active}/${machine.limits.maxInstances} running`,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <li
                key={`${client.connection.id}:${machine.id}`}
                className="border-t first:border-t-0"
              >
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/40"
                  onClick={() => onOpen({ client, machine })}
                >
                  <Box
                    size={16}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{machine.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {meta}
                    </span>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <i
                      className={`h-2 w-2 rounded-full ${active > 0 ? 'bg-success' : 'border-[1.5px] border-muted-foreground'}`}
                    />
                    {active > 0 ? `${active} active` : 'Ready'}
                  </span>
                  <ChevronRight
                    size={15}
                    strokeWidth={1.75}
                    className="shrink-0 text-muted-foreground"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const clampInt = (raw: string, fallback: number, min: number, max: number) => {
  if (!raw.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

const clampNum = (raw: string, fallback: number, min: number, max: number) => {
  if (!raw.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const SEGMENTS_AUTO =
  'segments mr-0 [&>button]:w-auto [&>button]:whitespace-nowrap [&>button]:px-3';

/** Form page inside Settings → Machines for creating a new Scalable or Managed Machine. */
export function AddElasticMachine({
  clients,
  kind = 'scalable',
  initialHost,
  onCreated,
  onTyped,
  onClose,
}: {
  clients: Client[];
  kind?: ElasticKind;
  initialHost?: Client;
  onCreated: (target: ElasticTarget) => void;
  onTyped: (typed: boolean) => void;
  onClose: () => void;
}) {
  const isManaged = kind === 'managed';
  const capable = clients.filter(
    (c) => c.state === 'online' && c.machine?.elastic
  );
  const [hostId, setHostId] = useState(
    initialHost?.connection.id ?? capable[0]?.connection.id ?? ''
  );
  const host = capable.find((c) => c.connection.id === hostId) ?? capable[0];

  const [drivers, setDrivers] = useState<ElasticDriverInfo[]>([]);
  const [probing, setProbing] = useState(false);
  const [name, setName] = useState(
    isManaged ? 'Local Dev Box' : 'Local Docker Sandbox'
  );
  const [driver, setDriver] = useState('docker');
  const [k8sNamespace, setK8sNamespace] = useState('agent-kit');
  const [k8sStorageClass, setK8sStorageClass] = useState('');
  const [cfWorkerName, setCfWorkerName] = useState('agent-kit-cf-worker');
  const [cfWorkerUrl, setCfWorkerUrl] = useState('');
  const [cfAccountId, setCfAccountId] = useState('');
  const [cfInstanceType, setCfInstanceType] = useState('standard-1');
  const [cfAdminToken, setCfAdminToken] = useState('');
  const [cfApiToken, setCfApiToken] = useState('');
  const [authMode, setAuthMode] = useState<
    'setup-token' | 'api-key' | 'persistent' | 'none'
  >('setup-token');
  const [token, setToken] = useState('');
  const [egressMode, setEgressMode] = useState<'allowlist' | 'open'>(
    isManaged ? 'open' : 'allowlist'
  );
  const [maxInstances, setMaxInstances] = useState('3');
  const [whenFull, setWhenFull] = useState<'queue' | 'reject'>('queue');
  const [diskGb, setDiskGb] = useState('10');
  const [idleSleepMin, setIdleSleepMin] = useState('15');
  const [keepAwake, setKeepAwake] = useState(false);
  const [maxPermission, setMaxPermission] = useState<PermissionLevel>('full');
  const [destroyOnSettle, setDestroyOnSettle] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    onTyped(Boolean(token.trim() || cfAdminToken.trim() || cfApiToken.trim()));
    return () => onTyped(false);
  }, [onTyped, token, cfAdminToken, cfApiToken]);

  useEffect(() => {
    setDrivers([]);
    if (!host) return;
    let live = true;
    setProbing(true);
    void host
      .call<{ drivers: ElasticDriverInfo[] }>('GET', 'elastic/drivers')
      .then((res) => {
        if (live) setDrivers(res.drivers);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setProbing(false);
      });
    return () => {
      live = false;
    };
  }, [host]);

  const driverInfo = drivers.find((d) => d.id === driver);

  const submit = async () => {
    if (!host) return;
    setBusy(true);
    setProblem(null);
    try {
      const needsToken = authMode === 'setup-token' || authMode === 'api-key';
      const secretKey =
        needsToken && token.trim() ? newSecretKey('claude') : undefined;
      const providers =
        authMode === 'persistent'
          ? [{ kind: 'claude' as const, mode: 'persistent' as const }]
          : needsToken
            ? [
                {
                  kind: 'claude' as const,
                  mode: authMode,
                  ...(secretKey && { secretKey }),
                },
              ]
            : [];
      const cfAdminKey =
        driver === 'cloudflare' && cfAdminToken.trim()
          ? newSecretKey('cf-admin')
          : undefined;
      const cfApiKey =
        driver === 'cloudflare' && cfApiToken.trim()
          ? newSecretKey('cf-api')
          : undefined;
      const secretsMap: Record<string, string> = {};
      if (secretKey && token.trim()) secretsMap[secretKey] = token.trim();
      if (cfAdminKey && cfAdminToken.trim()) {
        secretsMap[cfAdminKey] = cfAdminToken.trim();
      }
      if (cfApiKey && cfApiToken.trim()) {
        secretsMap[cfApiKey] = cfApiToken.trim();
      }
      const secrets =
        Object.keys(secretsMap).length > 0 ? secretsMap : undefined;
      const driverConfig =
        driver === 'k8s'
          ? {
              namespace: k8sNamespace.trim() || 'agent-kit',
              ...(isManaged &&
                k8sStorageClass.trim() && {
                  storageClass: k8sStorageClass.trim(),
                }),
            }
          : driver === 'cloudflare'
            ? {
                workerName: cfWorkerName.trim() || 'agent-kit-cf-worker',
                ...(cfWorkerUrl.trim() && { workerUrl: cfWorkerUrl.trim() }),
                ...(cfAccountId.trim() && { accountId: cfAccountId.trim() }),
                instanceType: cfInstanceType,
                ...(cfAdminKey && { adminTokenSecretKey: cfAdminKey }),
                ...(cfApiKey && { apiTokenSecretKey: cfApiKey }),
              }
            : {};
      const created = await host.call<ElasticMachine>(
        'POST',
        'elastic/machines',
        {
          name: name.trim(),
          kind,
          driver,
          driverConfig,
          defaultCwd: '/workspace',
          env: {},
          network: {
            ingressMode: 'port-forward',
            egressMode,
            egressRules: [],
          },
          limits: isManaged
            ? {
                maxInstances: 1,
                maxThreadsPerInstance: 0,
                whenFull: 'queue',
                diskGb: clampInt(diskGb, 10, 1, 10_000),
                idleSleepSec: clampInt(idleSleepMin, 15, 0, 1440) * 60,
                idleDestroySec: 0,
                destroyOnSettle: false,
                maxLifetimeSec: 0,
                keepAwake,
                maxPermission,
              }
            : {
                maxInstances: clampInt(maxInstances, 3, 1, 100),
                maxThreadsPerInstance: 1,
                whenFull,
                idleSleepSec: 0,
                idleDestroySec: 900,
                destroyOnSettle,
                maxLifetimeSec: 14_400,
                maxPermission,
              },
          providers,
          ...(secrets && { secrets }),
        }
      );
      host.elasticMachines.set(created.id, created);
      host.elasticChanged.bump();
      onCreated({ client: host, machine: created });
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex max-w-[540px] flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="text-muted-foreground">
        {isManaged
          ? 'Create a persistent machine with its own disk that pauses when idle and wakes automatically when you send a message or browse folders.'
          : 'Configure an isolated container pool on a host machine. Agent credentials stay on the host and are injected at the egress proxy.'}
      </p>

      {capable.length > 1 && (
        <Field label="Host machine">
          <select
            className="field"
            value={host?.connection.id ?? ''}
            onChange={(e) => setHostId(e.target.value)}
          >
            {capable.map((c) => (
              <option key={c.connection.id} value={c.connection.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field label="Name">
        <Input
          autoFocus
          value={name}
          placeholder={isManaged ? 'Local Dev Box' : 'Local Docker Sandbox'}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className="font-medium">Runtime driver</span>
        <div className="flex items-center gap-3">
          <Segments
            label="Runtime driver"
            className={SEGMENTS_AUTO}
            options={[
              { key: 'docker', text: 'Docker' },
              { key: 'k8s', text: 'Kubernetes' },
              { key: 'cloudflare', text: 'Cloudflare' },
            ]}
            value={driver}
            onChange={setDriver}
          />
          {probing ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Spin size={12} /> Probing…
            </span>
          ) : driverInfo ? (
            <span
              className={`flex items-center gap-1.5 text-xs ${driverInfo.ok ? 'text-muted-foreground' : 'text-warning-text'}`}
            >
              <i
                className={`h-2 w-2 rounded-full ${driverInfo.ok ? 'bg-success' : 'bg-warning'}`}
              />
              {driverInfo.ok
                ? `${driverInfo.name} ready`
                : (driverInfo.error ?? 'Not available')}
            </span>
          ) : null}
        </div>
      </div>

      {driver === 'k8s' && (
        <div className={isManaged ? 'grid grid-cols-2 gap-3' : ''}>
          <Field
            label="Kubernetes namespace"
            help="Pods, Secrets, and NetworkPolicies are created in this namespace."
          >
            <Input
              value={k8sNamespace}
              placeholder="agent-kit"
              onChange={(e) => setK8sNamespace(e.target.value)}
            />
          </Field>
          {isManaged && (
            <Field
              label="Storage class (optional)"
              help="Leave blank to use the cluster default StorageClass."
            >
              <Input
                value={k8sStorageClass}
                placeholder="Cluster default"
                onChange={(e) => setK8sStorageClass(e.target.value)}
              />
            </Field>
          )}
        </div>
      )}

      {driver === 'cloudflare' && (
        <div className="card flex flex-col gap-3 p-3.5">
          <div className="flex flex-col">
            <span className="font-medium">Cloudflare Containers</span>
            <span className="text-xs text-muted-foreground">
              {isManaged
                ? 'Deploy a thin compute Worker or reuse an existing one. Pausing captures a full-disk Cloudflare Container snapshot (30-day TTL refreshed on each wake) and stops compute to $0.'
                : 'Deploy a thin compute Worker into your Cloudflare account or point at an existing one. Claude & egress secrets stay on your host and are injected in Durable Object memory via '}
              {!isManaged && (
                <>
                  <code className="font-mono">interceptOutboundHttps</code>.
                </>
              )}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Worker name">
              <Input
                value={cfWorkerName}
                placeholder="agent-kit-cf-worker"
                onChange={(e) => setCfWorkerName(e.target.value)}
              />
            </Field>
            <Field label="Container tier">
              <select
                aria-label="Container tier"
                className="field"
                value={cfInstanceType}
                onChange={(e) => setCfInstanceType(e.target.value)}
              >
                {CLOUDFLARE_TIER_OPTIONS.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.text}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Worker URL (optional)"
              help="Filled automatically after deploying the Worker."
            >
              <Input
                value={cfWorkerUrl}
                placeholder="https://agent-kit-cf-worker.your-subdomain.workers.dev"
                onChange={(e) => setCfWorkerUrl(e.target.value)}
              />
            </Field>
            <Field
              label="Cloudflare Account ID (optional)"
              help="Used by one-click Deploy Worker."
            >
              <Input
                value={cfAccountId}
                placeholder="32-char account ID"
                onChange={(e) => setCfAccountId(e.target.value)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Worker admin token (optional)"
              help="Leave blank to auto-generate, or paste an existing Worker's ADMIN_TOKEN."
            >
              <Input
                type="password"
                value={cfAdminToken}
                placeholder="Auto-generated if left blank"
                onChange={(e) => setCfAdminToken(e.target.value)}
              />
            </Field>
            <Field
              label="Cloudflare API token (optional, for Deploy)"
              help="Stored on your host only (never in SQLite). Optional when logged in with Wrangler."
            >
              <Input
                type="password"
                value={cfApiToken}
                placeholder="Paste Cloudflare API token"
                onChange={(e) => setCfApiToken(e.target.value)}
              />
            </Field>
          </div>
        </div>
      )}

      <div className="card flex flex-col gap-3 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="font-medium">Claude credentials</span>
            <span className="text-xs text-muted-foreground">
              {authMode === 'persistent'
                ? 'Sign in once inside the managed machine; credentials stay on its persistent disk.'
                : 'Stored on the host only — injected by the outbound egress proxy on API requests, never exposed inside the container.'}
            </span>
          </div>
        </div>
        <Segments
          label="Claude credential mode"
          className={`${SEGMENTS_AUTO} self-start`}
          options={
            isManaged
              ? [
                  { key: 'setup-token', text: 'Setup token' },
                  { key: 'api-key', text: 'API key' },
                  { key: 'persistent', text: 'Persistent login' },
                  { key: 'none', text: 'Configure later' },
                ]
              : [
                  { key: 'setup-token', text: 'Setup token' },
                  { key: 'api-key', text: 'API key' },
                  { key: 'none', text: 'Configure later' },
                ]
          }
          value={authMode}
          onChange={(k) => setAuthMode(k as typeof authMode)}
        />
        {(authMode === 'setup-token' || authMode === 'api-key') && (
          <Field
            label={
              authMode === 'setup-token'
                ? 'Claude setup token'
                : 'Anthropic API key'
            }
            help={
              authMode === 'setup-token'
                ? 'Run `claude setup-token` locally and paste the token here.'
                : 'Starts with sk-ant-api03-…'
            }
          >
            <Input
              type="password"
              value={token}
              placeholder={
                authMode === 'setup-token' ? 'sk-ant-oat01-…' : 'sk-ant-api03-…'
              }
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
        )}
      </div>

      {isManaged ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Egress policy</span>
              <Segments
                label="Egress policy"
                className={`${SEGMENTS_AUTO} self-start`}
                options={[
                  { key: 'open', text: 'Open' },
                  { key: 'allowlist', text: 'Allowlist' },
                ]}
                value={egressMode}
                onChange={(k) => setEgressMode(k as 'allowlist' | 'open')}
              />
            </div>
            {driver !== 'cloudflare' && (
              <Field label="Persistent disk (GB)">
                <Input
                  type="number"
                  min={1}
                  max={10000}
                  value={diskGb}
                  onChange={(e) => setDiskGb(e.target.value)}
                />
              </Field>
            )}
            <Field
              label="Pause after idle (minutes)"
              help="0 disables auto-pause."
            >
              <Input
                type="number"
                min={0}
                max={1440}
                value={idleSleepMin}
                onChange={(e) => setIdleSleepMin(e.target.value)}
              />
            </Field>
            <Field label="Max permission">
              <select
                className="field"
                value={maxPermission}
                onChange={(e) =>
                  setMaxPermission(e.target.value as PermissionLevel)
                }
              >
                {(['ask', 'edits', 'auto', 'full'] as PermissionLevel[]).map(
                  (lvl) => (
                    <option key={lvl} value={lvl}>
                      {PERMISSIONS[lvl].label}
                    </option>
                  )
                )}
              </select>
            </Field>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-lg border px-3.5 py-2.5">
            <div className="flex flex-col">
              <span className="font-medium">Keep awake</span>
              <span className="text-xs text-muted-foreground">
                Prevent automatic idle pause until you turn this off or pause
                manually.
              </span>
            </div>
            <Toggle
              on={keepAwake}
              label="Keep awake"
              onClick={() => setKeepAwake((v) => !v)}
            />
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">Egress policy</span>
              <Segments
                label="Egress policy"
                className={`${SEGMENTS_AUTO} self-start`}
                options={[
                  { key: 'allowlist', text: 'Allowlist' },
                  { key: 'open', text: 'Open' },
                ]}
                value={egressMode}
                onChange={(k) => setEgressMode(k as 'allowlist' | 'open')}
              />
            </div>
            <Field label="Max running instances">
              <Input
                type="number"
                min={1}
                max={100}
                value={maxInstances}
                onChange={(e) => setMaxInstances(e.target.value)}
              />
            </Field>
            <div className="flex flex-col gap-1.5">
              <span className="font-medium">When at capacity</span>
              <Segments
                label="When at capacity"
                className={`${SEGMENTS_AUTO} self-start`}
                options={[
                  { key: 'queue', text: 'Queue' },
                  { key: 'reject', text: 'Reject' },
                ]}
                value={whenFull}
                onChange={(k) => setWhenFull(k as 'queue' | 'reject')}
              />
            </div>
            <Field label="Max permission">
              <select
                className="field"
                value={maxPermission}
                onChange={(e) =>
                  setMaxPermission(e.target.value as PermissionLevel)
                }
              >
                {(['ask', 'edits', 'auto', 'full'] as PermissionLevel[]).map(
                  (lvl) => (
                    <option key={lvl} value={lvl}>
                      {PERMISSIONS[lvl].label}
                    </option>
                  )
                )}
              </select>
            </Field>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-lg border px-3.5 py-2.5">
            <div className="flex flex-col">
              <span className="font-medium">
                Destroy container when settled
              </span>
              <span className="text-xs text-muted-foreground">
                Session history is synced to the host and restored automatically
                on the next turn.
              </span>
            </div>
            <Toggle
              on={destroyOnSettle}
              label="Destroy container when settled"
              onClick={() => setDestroyOnSettle((v) => !v)}
            />
          </div>
        </>
      )}

      {problem && (
        <p role="alert" className="text-xs text-destructive-text">
          {problem}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !name.trim() || !host}>
          {busy && <Spin />}
          {isManaged ? 'Create managed machine' : 'Create scalable machine'}
        </Button>
        <Button kind="second" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const DETAIL_TABS = [
  { key: 'overview', text: 'Overview' },
  { key: 'env', text: 'Environment & Egress' },
  { key: 'activity', text: 'Activity & Audit' },
];

/** 3-tab drill-in page for a single Scalable Machine inside Settings → Machines. */
export function ElasticMachinePage({
  target,
  onTyped,
  onDeleted,
}: {
  target: ElasticTarget;
  onTyped?: (typed: boolean) => void;
  onDeleted: () => void;
}) {
  const { client } = target;
  useSignal(client.elasticChanged);
  useSignal(client.changed);

  const liveMachine =
    client.elasticMachines.get(target.machine.id) ?? target.machine;
  const isManaged = liveMachine.kind === 'managed';
  const instances = [...client.elasticInstances.values()]
    .filter((i) => i.machineId === liveMachine.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const activeInstances = instances.filter((i) => isLiveState(i.state));
  const managedInstance = isManaged
    ? client.elasticInstanceForMachine(liveMachine.id)
    : undefined;
  const managedState = managedInstance?.phase ?? managedInstance?.state;
  const managedRunning = managedState === 'running';
  const managedPaused = managedState === 'sleeping';
  const managedWaking = isWakingState(managedState);
  const managedStopping = managedState === 'destroying';
  const managedThreadCount = isManaged
    ? [...client.threads.values()].filter(
        (t) => t.elastic?.machineId === liveMachine.id && !t.archived
      ).length
    : 0;
  const buildLogs = client.elasticBuildLogs.get(liveMachine.id) ?? [];
  const building = client.elasticBuilding.get(liveMachine.id) ?? false;

  const [tab, setTab] = useState<'overview' | 'env' | 'activity'>('overview');
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [auditEntries, setAuditEntries] = useState<EgressAuditEntry[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);
  const [logsOpen, setLogsOpen] = useState<{
    instanceId: string;
    text: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [busyPower, setBusyPower] = useState(false);
  const [busyKeepAwake, setBusyKeepAwake] = useState(false);
  const [probingDriver, setProbingDriver] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const isCloudflare = liveMachine.driver === 'cloudflare';
  const serverCfWorkerUrl = String(liveMachine.driverConfig.workerUrl ?? '');
  const serverCfWorkerName = String(
    liveMachine.driverConfig.workerName ?? 'agent-kit-cf-worker'
  );
  const serverCfAccountId = String(liveMachine.driverConfig.accountId ?? '');
  const serverCfInstanceType = String(
    liveMachine.driverConfig.instanceType ?? 'standard-1'
  );
  const cfHasAdminToken = Boolean(liveMachine.driverConfig.hasAdminToken);
  const cfHasApiToken = Boolean(liveMachine.driverConfig.hasApiToken);

  const [cfWorkerUrl, setCfWorkerUrl] = useState(serverCfWorkerUrl);
  const [cfWorkerName, setCfWorkerName] = useState(serverCfWorkerName);
  const [cfAccountId, setCfAccountId] = useState(serverCfAccountId);
  const [cfInstanceType, setCfInstanceType] = useState(serverCfInstanceType);
  const [cfNewAdminToken, setCfNewAdminToken] = useState('');
  const [cfNewApiToken, setCfNewApiToken] = useState('');

  // Editable form state for Environment & Egress tab.
  const [name, setName] = useState(liveMachine.name);
  const [image, setImage] = useState(liveMachine.image ?? '');
  const [dockerfile, setDockerfile] = useState(liveMachine.dockerfile ?? '');
  const [setupScript, setSetupScript] = useState(liveMachine.setupScript ?? '');
  const [defaultCwd, setDefaultCwd] = useState(
    liveMachine.defaultCwd || '/workspace'
  );
  const [envText, setEnvText] = useState(() => formatEnvLines(liveMachine.env));
  const [egressMode, setEgressMode] = useState<'allowlist' | 'open'>(
    liveMachine.network.egressMode
  );
  const [rules, setRules] = useState<EgressRule[]>(
    liveMachine.network.egressRules
  );
  const [ruleHostText, setRuleHostText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      liveMachine.network.egressRules.map((r) => [r.id, r.hosts.join(', ')])
    )
  );
  const [ruleSecrets, setRuleSecrets] = useState<Record<string, string>>({});
  const claudeProv = liveMachine.providers.find((p) => p.kind === 'claude');
  const [claudeMode, setClaudeMode] = useState<
    'setup-token' | 'api-key' | 'persistent'
  >(
    claudeProv?.mode === 'api-key'
      ? 'api-key'
      : claudeProv?.mode === 'persistent'
        ? 'persistent'
        : 'setup-token'
  );
  const [newClaudeToken, setNewClaudeToken] = useState('');
  const [maxInstances, setMaxInstances] = useState(
    String(liveMachine.limits.maxInstances)
  );
  const [whenFull, setWhenFull] = useState<'queue' | 'reject'>(
    liveMachine.limits.whenFull
  );
  const [cpu, setCpu] = useState(String(liveMachine.limits.cpu ?? 2));
  const [memoryMb, setMemoryMb] = useState(
    String(liveMachine.limits.memoryMb ?? 2048)
  );
  const [diskGb, setDiskGb] = useState(String(liveMachine.limits.diskGb ?? 10));
  const [idleSleepMin, setIdleSleepMin] = useState(
    String(Math.round((liveMachine.limits.idleSleepSec ?? 900) / 60))
  );
  const [keepAwake, setKeepAwake] = useState(
    Boolean(liveMachine.limits.keepAwake)
  );
  const [idleDestroySec, setIdleDestroySec] = useState(
    String(liveMachine.limits.idleDestroySec)
  );
  const [maxLifetimeSec, setMaxLifetimeSec] = useState(
    String(liveMachine.limits.maxLifetimeSec)
  );
  const [maxPermission, setMaxPermission] = useState<PermissionLevel>(
    liveMachine.limits.maxPermission
  );
  const [destroyOnSettle, setDestroyOnSettle] = useState(
    liveMachine.limits.destroyOnSettle
  );
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const serverClaudeMode: 'setup-token' | 'api-key' | 'persistent' =
    claudeProv?.mode === 'api-key'
      ? 'api-key'
      : claudeProv?.mode === 'persistent'
        ? 'persistent'
        : 'setup-token';

  const syncFormFromMachine = useCallback((m: ElasticMachine) => {
    const prov = m.providers.find((p) => p.kind === 'claude');
    setName(m.name);
    setImage(m.image ?? '');
    setDockerfile(m.dockerfile ?? '');
    setSetupScript(m.setupScript ?? '');
    setDefaultCwd(m.defaultCwd || '/workspace');
    setEnvText(formatEnvLines(m.env));
    setEgressMode(m.network.egressMode);
    setRules(m.network.egressRules);
    setRuleHostText(
      Object.fromEntries(
        m.network.egressRules.map((r) => [r.id, r.hosts.join(', ')])
      )
    );
    setClaudeMode(
      prov?.mode === 'api-key'
        ? 'api-key'
        : prov?.mode === 'persistent'
          ? 'persistent'
          : 'setup-token'
    );
    setMaxInstances(String(m.limits.maxInstances));
    setWhenFull(m.limits.whenFull);
    setCpu(String(m.limits.cpu ?? 2));
    setMemoryMb(String(m.limits.memoryMb ?? 2048));
    setDiskGb(String(m.limits.diskGb ?? 10));
    setIdleSleepMin(String(Math.round((m.limits.idleSleepSec ?? 900) / 60)));
    setKeepAwake(Boolean(m.limits.keepAwake));
    setIdleDestroySec(String(m.limits.idleDestroySec));
    setMaxLifetimeSec(String(m.limits.maxLifetimeSec));
    setMaxPermission(m.limits.maxPermission);
    setDestroyOnSettle(m.limits.destroyOnSettle);
    setCfWorkerUrl(String(m.driverConfig.workerUrl ?? ''));
    setCfWorkerName(String(m.driverConfig.workerName ?? 'agent-kit-cf-worker'));
    setCfAccountId(String(m.driverConfig.accountId ?? ''));
    setCfInstanceType(String(m.driverConfig.instanceType ?? 'standard-1'));
  }, []);

  const rulesChanged =
    rules.length !== liveMachine.network.egressRules.length ||
    rules.some((r, idx) => {
      const orig = liveMachine.network.egressRules[idx];
      if (!orig) return true;
      const hostsStr = ruleHostText[r.id] ?? r.hosts.join(', ');
      return (
        r.id !== orig.id ||
        r.name !== orig.name ||
        hostsStr !== orig.hosts.join(', ') ||
        JSON.stringify(r.inject ?? null) !== JSON.stringify(orig.inject ?? null)
      );
    });

  const isDirty =
    Boolean(newClaudeToken.trim()) ||
    Boolean(cfNewAdminToken.trim()) ||
    Boolean(cfNewApiToken.trim()) ||
    Object.values(ruleSecrets).some((v) => v.trim()) ||
    name !== liveMachine.name ||
    image !== (liveMachine.image ?? '') ||
    dockerfile !== (liveMachine.dockerfile ?? '') ||
    setupScript !== (liveMachine.setupScript ?? '') ||
    defaultCwd !== (liveMachine.defaultCwd || '/workspace') ||
    envText !== formatEnvLines(liveMachine.env) ||
    egressMode !== liveMachine.network.egressMode ||
    claudeMode !== serverClaudeMode ||
    cpu !== String(liveMachine.limits.cpu ?? 2) ||
    memoryMb !== String(liveMachine.limits.memoryMb ?? 2048) ||
    maxPermission !== liveMachine.limits.maxPermission ||
    rulesChanged ||
    (isCloudflare &&
      (cfWorkerUrl !== serverCfWorkerUrl ||
        cfWorkerName !== serverCfWorkerName ||
        cfAccountId !== serverCfAccountId ||
        cfInstanceType !== serverCfInstanceType)) ||
    (isManaged
      ? diskGb !== String(liveMachine.limits.diskGb ?? 10) ||
        idleSleepMin !==
          String(Math.round((liveMachine.limits.idleSleepSec ?? 900) / 60)) ||
        keepAwake !== Boolean(liveMachine.limits.keepAwake)
      : maxInstances !== String(liveMachine.limits.maxInstances) ||
        whenFull !== liveMachine.limits.whenFull ||
        idleDestroySec !== String(liveMachine.limits.idleDestroySec) ||
        maxLifetimeSec !== String(liveMachine.limits.maxLifetimeSec) ||
        destroyOnSettle !== liveMachine.limits.destroyOnSettle);

  const lastSyncedAt = useState(() => ({ at: liveMachine.updatedAt }))[0];
  useEffect(() => {
    if (liveMachine.updatedAt !== lastSyncedAt.at) {
      if (!isDirty) {
        syncFormFromMachine(liveMachine);
      }
      lastSyncedAt.at = liveMachine.updatedAt;
    }
  }, [liveMachine, isDirty, lastSyncedAt, syncFormFromMachine]);

  useEffect(() => {
    onTyped?.(isDirty);
    return () => onTyped?.(false);
  }, [onTyped, isDirty]);

  const loadUsageAndAudit = useCallback(
    async (isCancelled?: () => boolean) => {
      setLoadingActivity(true);
      try {
        const [u, a] = await Promise.all([
          client
            .call<UsageResponse>(
              'GET',
              `elastic/machines/${liveMachine.id}/usage`
            )
            .catch(() => null),
          client
            .call<{
              entries: EgressAuditEntry[];
            }>('GET', `elastic/machines/${liveMachine.id}/audit`)
            .catch(() => ({ entries: [] })),
        ]);
        if (isCancelled?.()) return;
        if (u) setUsage(u);
        setAuditEntries(a.entries);
      } finally {
        if (!isCancelled?.()) setLoadingActivity(false);
      }
    },
    [client, liveMachine.id]
  );

  useEffect(() => {
    let cancelled = false;
    void loadUsageAndAudit(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadUsageAndAudit, tab]);

  const liveAudit = client.elasticAudit.get(liveMachine.id) ?? [];
  const mergedAudit = (() => {
    const seen = new Set(liveAudit.map((e) => e.id));
    return [...liveAudit, ...auditEntries.filter((e) => !seen.has(e.id))];
  })();

  const buildImage = async () => {
    setActionError(null);
    setProbeResult(null);
    client.elasticBuildLogs.set(liveMachine.id, []);
    client.elasticBuilding.set(liveMachine.id, true);
    client.elasticChanged.bump();
    try {
      const res = await client.call<{ imageTag: string; workerUrl?: string }>(
        'POST',
        `elastic/machines/${liveMachine.id}/build`,
        {},
        600_000
      );
      setImage(res.imageTag);
      if (res.workerUrl) setCfWorkerUrl(res.workerUrl);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      client.elasticBuilding.set(liveMachine.id, false);
      client.elasticChanged.bump();
    }
  };

  const testConnection = async () => {
    setActionError(null);
    setProbeResult(null);
    setProbingDriver(true);
    try {
      const res = await client.call<ElasticDriverInfo>(
        'POST',
        `elastic/machines/${liveMachine.id}/probe`,
        {},
        15_000
      );
      setProbeResult({
        ok: res.ok,
        message: res.ok
          ? `${res.name} reachable`
          : (res.error ?? 'Connection check failed'),
      });
    } catch (err) {
      setProbeResult({ ok: false, message: (err as Error).message });
    } finally {
      setProbingDriver(false);
    }
  };

  const destroyOne = async (instanceId: string) => {
    setActionError(null);
    setBusyAction(true);
    try {
      await client.call('DELETE', `elastic/instances/${instanceId}`);
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusyAction(false);
    }
  };

  const pauseMachine = async () => {
    setActionError(null);
    setBusyPower(true);
    try {
      await client.call(
        'POST',
        `elastic/machines/${liveMachine.id}/sleep`,
        {},
        210_000
      );
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusyPower(false);
    }
  };

  const wakeMachine = async () => {
    setActionError(null);
    setBusyPower(true);
    try {
      await client.call(
        'POST',
        `elastic/machines/${liveMachine.id}/wake`,
        {},
        180_000
      );
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusyPower(false);
    }
  };

  const toggleKeepAwake = async () => {
    setActionError(null);
    setBusyKeepAwake(true);
    const nextVal = !liveMachine.limits.keepAwake;
    try {
      const updated = await client.call<ElasticMachine>(
        'PATCH',
        `elastic/machines/${liveMachine.id}`,
        { limits: { keepAwake: nextVal } }
      );
      client.elasticMachines.set(updated.id, updated);
      client.elasticChanged.bump();
      setKeepAwake(Boolean(updated.limits.keepAwake));
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setBusyKeepAwake(false);
    }
  };

  const openLogs = async (instanceId: string) => {
    setActionError(null);
    try {
      const { logs } = await client.call<{ logs: string }>(
        'GET',
        `elastic/instances/${instanceId}/logs?tail=200`
      );
      setLogsOpen({
        instanceId,
        text: logs || '(No logs returned by runtime.)',
      });
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const saveConfig = async () => {
    setSaving(true);
    setSavedNotice(null);
    setActionError(null);
    try {
      const secrets: Record<string, string | null> = {};
      let claudeSecretKey = claudeProv?.secretKey;
      if (newClaudeToken.trim()) {
        claudeSecretKey = claudeSecretKey || newSecretKey('claude');
        secrets[claudeSecretKey] = newClaudeToken.trim();
      }
      for (const [key, val] of Object.entries(ruleSecrets)) {
        if (val.trim()) secrets[key] = val.trim();
      }
      let nextDriverConfig: Record<string, unknown> | undefined;
      if (isCloudflare) {
        const adminKey =
          typeof liveMachine.driverConfig.adminTokenSecretKey === 'string' &&
          liveMachine.driverConfig.adminTokenSecretKey.trim()
            ? liveMachine.driverConfig.adminTokenSecretKey.trim()
            : `cf-admin-${liveMachine.id}`;
        const apiKey =
          typeof liveMachine.driverConfig.apiTokenSecretKey === 'string' &&
          liveMachine.driverConfig.apiTokenSecretKey.trim()
            ? liveMachine.driverConfig.apiTokenSecretKey.trim()
            : `cf-api-${liveMachine.id}`;
        if (cfNewAdminToken.trim()) secrets[adminKey] = cfNewAdminToken.trim();
        if (cfNewApiToken.trim()) secrets[apiKey] = cfNewApiToken.trim();
        nextDriverConfig = {
          ...liveMachine.driverConfig,
          workerName: cfWorkerName.trim() || 'agent-kit-cf-worker',
          workerUrl: cfWorkerUrl.trim() || undefined,
          accountId: cfAccountId.trim() || undefined,
          instanceType: cfInstanceType,
          adminTokenSecretKey: adminKey,
          apiTokenSecretKey: apiKey,
        };
      }
      const nextProviders = [
        ...liveMachine.providers.filter((p) => p.kind !== 'claude'),
        ...(claudeMode === 'persistent'
          ? [{ kind: 'claude' as const, mode: 'persistent' as const }]
          : claudeSecretKey || claudeProv
            ? [
                {
                  kind: 'claude' as const,
                  mode: claudeMode,
                  ...(claudeSecretKey && { secretKey: claudeSecretKey }),
                },
              ]
            : []),
      ];
      const parsedRules: EgressRule[] = rules.map((r) => {
        const rawHosts = ruleHostText[r.id] ?? r.hosts.join(', ');
        const hosts = rawHosts
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean);
        if (!hosts.length) {
          throw new Error(
            `Rule "${r.name || r.id}" must include at least one host.`
          );
        }
        return { ...r, name: r.name.trim() || r.id, hosts };
      });
      const updated = await client.call<ElasticMachine>(
        'PATCH',
        `elastic/machines/${liveMachine.id}`,
        {
          name: name.trim(),
          ...(nextDriverConfig && { driverConfig: nextDriverConfig }),
          image: image.trim(),
          dockerfile: dockerfile.trim(),
          setupScript: setupScript.trim(),
          defaultCwd: defaultCwd.trim() || '/workspace',
          env: parseEnvLines(envText),
          network: {
            ingressMode: liveMachine.network.ingressMode,
            egressMode,
            egressRules: parsedRules,
          },
          limits: isManaged
            ? {
                ...liveMachine.limits,
                maxInstances: 1,
                maxThreadsPerInstance: 0,
                destroyOnSettle: false,
                cpu: clampNum(cpu, 2, 0.25, 64),
                memoryMb: clampInt(memoryMb, 2048, 128, 262_144),
                diskGb: clampInt(diskGb, 10, 1, 10_000),
                idleSleepSec: clampInt(idleSleepMin, 15, 0, 1440) * 60,
                keepAwake,
                maxPermission,
              }
            : {
                ...liveMachine.limits,
                maxInstances: clampInt(maxInstances, 3, 1, 100),
                whenFull,
                cpu: clampNum(cpu, 2, 0.25, 64),
                memoryMb: clampInt(memoryMb, 2048, 128, 262_144),
                idleDestroySec: clampInt(idleDestroySec, 900, 0, 86_400 * 30),
                maxLifetimeSec: clampInt(
                  maxLifetimeSec,
                  14_400,
                  0,
                  86_400 * 30
                ),
                maxPermission,
                destroyOnSettle,
              },
          providers: nextProviders,
          ...(Object.keys(secrets).length > 0 && { secrets }),
        }
      );
      client.elasticMachines.set(updated.id, updated);
      client.elasticChanged.bump();
      syncFormFromMachine(updated);
      lastSyncedAt.at = updated.updatedAt;
      setNewClaudeToken('');
      setCfNewAdminToken('');
      setCfNewApiToken('');
      setRuleSecrets({});
      setSavedNotice(
        isManaged
          ? 'Saved managed machine settings.'
          : 'Saved and applied to pool.'
      );
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const removeMachine = async () => {
    setBusyAction(true);
    setActionError(null);
    try {
      await client.call('DELETE', `elastic/machines/${liveMachine.id}`);
      client.elasticMachines.delete(liveMachine.id);
      client.elasticChanged.bump();
      onDeleted();
    } catch (err) {
      setActionError((err as Error).message);
      setBusyAction(false);
    }
  };

  const addRule = () => {
    const id = `rule-${Math.random().toString(36).slice(2, 7)}`;
    setRules((prev) => [
      ...prev,
      {
        id,
        name: 'Custom API',
        hosts: ['api.example.com'],
        methods: ['GET', 'POST'],
        pathPrefixes: ['/'],
      },
    ]);
    setRuleHostText((prev) => ({ ...prev, [id]: 'api.example.com' }));
  };

  const managedStatusLabel = managedWaking
    ? (PHASE_LABEL[managedState!] ?? 'Waking…')
    : managedStopping
      ? 'Stopping…'
      : managedRunning
        ? 'Running'
        : managedPaused
          ? 'Paused'
          : managedState === 'failed'
            ? 'Failed'
            : 'Ready';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {isManaged ? (
            <Server size={14} strokeWidth={1.75} />
          ) : (
            <Box size={14} strokeWidth={1.75} />
          )}
          <span>{driverTitle(liveMachine.driver)}</span>
          <span>·</span>
          <span>Host: {client.name}</span>
          <span>·</span>
          <span>
            {isManaged
              ? managedStatusLabel
              : `${activeInstances.length}/${liveMachine.limits.maxInstances} running`}
          </span>
        </div>
        <Segments
          label="Machine detail tabs"
          className={SEGMENTS_AUTO}
          options={DETAIL_TABS}
          value={tab}
          onChange={(k) => setTab(k as typeof tab)}
        />
      </div>

      {actionError && (
        <p role="alert" className="text-xs text-destructive-text">
          {actionError}
        </p>
      )}

      {tab === 'overview' && (
        <div className="flex flex-col gap-4">
          {isManaged ? (
            <>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                  <span className="text-xs text-muted-foreground">Status</span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {managedWaking || managedStopping ? (
                      <Spin size={12} />
                    ) : (
                      <i
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${
                          managedRunning
                            ? 'bg-success'
                            : managedState === 'failed'
                              ? 'bg-destructive'
                              : 'border-[1.5px] border-muted-foreground'
                        }`}
                      />
                    )}
                    {managedStatusLabel}
                  </span>
                </div>
                <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                  <span className="text-xs text-muted-foreground">
                    {isCloudflare ? 'Container snapshot' : 'Persistent disk'}
                  </span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <HardDrive size={14} strokeWidth={1.75} />
                    {isCloudflare
                      ? `${cloudflareTierDiskGb(serverCfInstanceType)} GB tier`
                      : `${liveMachine.limits.diskGb ?? 10} GB`}
                  </span>
                </div>
                <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                  <span className="text-xs text-muted-foreground">
                    Egress security
                  </span>
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <Shield size={14} strokeWidth={1.75} />
                    {liveMachine.network.egressMode === 'allowlist'
                      ? 'Proxy allowlist'
                      : 'Open'}
                  </span>
                </div>
              </div>

              <div className="card flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium">Power &amp; auto-pause</span>
                  <span className="text-xs text-muted-foreground">
                    {liveMachine.limits.keepAwake
                      ? 'Keep awake is on — stays running until paused manually.'
                      : liveMachine.limits.idleSleepSec > 0
                        ? `Auto-pauses after ${Math.max(1, Math.round(liveMachine.limits.idleSleepSec / 60))} min idle · ${count(managedThreadCount, 'active thread')}`
                        : `Auto-pause disabled · ${count(managedThreadCount, 'active thread')}`}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-2 pr-1">
                    <span className="text-xs text-muted-foreground">
                      Keep awake
                    </span>
                    <Toggle
                      on={Boolean(liveMachine.limits.keepAwake)}
                      label="Keep awake"
                      disabled={busyKeepAwake}
                      onClick={() => void toggleKeepAwake()}
                    />
                  </div>
                  {managedRunning ? (
                    <Button
                      small
                      kind="second"
                      disabled={busyPower || managedStopping}
                      onClick={() => void pauseMachine()}
                    >
                      {busyPower ? <Spin size={12} /> : <Pause size={12} />}
                      Pause
                    </Button>
                  ) : (
                    <Button
                      small
                      disabled={busyPower || managedWaking || managedStopping}
                      onClick={() => void wakeMachine()}
                    >
                      {busyPower || managedWaking || managedStopping ? (
                        <Spin size={12} />
                      ) : (
                        <Play size={12} />
                      )}
                      {managedWaking
                        ? 'Waking…'
                        : managedStopping
                          ? 'Stopping…'
                          : managedPaused
                            ? 'Wake'
                            : 'Start'}
                    </Button>
                  )}
                  {managedInstance && (
                    <IconButton
                      icon={Terminal}
                      label={`Logs for ${managedInstance.id}`}
                      size={14}
                      onClick={() => void openLogs(managedInstance.id)}
                    />
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="grid grid-cols-3 gap-2.5">
              <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">
                  Active containers
                </span>
                <span className="text-lg font-medium">
                  {activeInstances.length} / {liveMachine.limits.maxInstances}
                </span>
              </div>
              <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">
                  Recorded turns
                </span>
                <span className="text-lg font-medium">
                  {usage?.summary.turns ?? 0}
                </span>
              </div>
              <div className="card flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">
                  Egress security
                </span>
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Shield size={14} strokeWidth={1.75} />
                  {liveMachine.network.egressMode === 'allowlist'
                    ? 'Proxy allowlist'
                    : 'Open'}
                </span>
              </div>
            </div>
          )}

          <div className="card flex flex-col gap-3 p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">
                  {isCloudflare
                    ? 'Cloudflare Worker & container'
                    : 'Worker image'}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {isCloudflare
                    ? serverCfWorkerUrl ||
                      `${serverCfWorkerName} (${serverCfInstanceType}) — not deployed yet`
                    : liveMachine.image || 'agent-kit-worker:latest (default)'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isCloudflare && (
                  <Button
                    small
                    kind="second"
                    disabled={probingDriver || !serverCfWorkerUrl}
                    onClick={() => void testConnection()}
                  >
                    {probingDriver ? <Spin size={13} /> : null}
                    Test connection
                  </Button>
                )}
                <Button
                  small
                  kind="second"
                  disabled={building}
                  onClick={() => void buildImage()}
                >
                  {building ? <Spin size={13} /> : <Hammer size={13} />}
                  {building
                    ? isCloudflare
                      ? 'Deploying…'
                      : 'Building…'
                    : isCloudflare
                      ? 'Deploy worker & container'
                      : 'Build worker image'}
                </Button>
              </div>
            </div>
            {probeResult && (
              <p
                className={`text-xs ${probeResult.ok ? 'text-success' : 'text-warning-text'}`}
              >
                {probeResult.message}
              </p>
            )}
            {buildLogs.length > 0 && (
              <pre className="max-h-36 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {buildLogs.join('\n')}
              </pre>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
              Instances
            </span>
            {instances.length === 0 ? (
              <div className="card px-3.5 py-3 text-xs text-muted-foreground">
                No containers have been started yet. Start a thread targeting{' '}
                <strong className="font-medium text-foreground">
                  {liveMachine.name}
                </strong>{' '}
                to wake one on demand.
              </div>
            ) : (
              <ul className="card">
                {instances.slice(0, 12).map((inst) => {
                  const live = isLiveState(inst.state);
                  const phaseWord =
                    PHASE_LABEL[inst.phase ?? inst.state] ?? inst.state;
                  return (
                    <li
                      key={inst.id}
                      className="flex items-center gap-3 border-t px-3.5 py-2.5 first:border-t-0"
                    >
                      <i
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          inst.state === 'failed'
                            ? 'bg-destructive'
                            : live
                              ? 'bg-success'
                              : 'border-[1.5px] border-muted-foreground'
                        }`}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-mono text-xs font-medium">
                          {inst.id}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {phaseWord} · started {dayAndTime(inst.createdAt)}
                          {inst.endedAt &&
                            ` · ran ${brief(inst.endedAt - inst.createdAt)}`}
                          {inst.error && ` · ${inst.error}`}
                        </span>
                      </div>
                      <IconButton
                        icon={Terminal}
                        label={`Logs for ${inst.id}`}
                        size={14}
                        onClick={() => void openLogs(inst.id)}
                      />
                      {live && (
                        <Button
                          small
                          kind="quiet"
                          disabled={busyAction}
                          onClick={() => void destroyOne(inst.id)}
                        >
                          Destroy
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {logsOpen && (
            <div className="card flex flex-col gap-2 p-3">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-medium">
                  Logs · {logsOpen.instanceId}
                </span>
                <Button small kind="quiet" onClick={() => setLogsOpen(null)}>
                  Hide
                </Button>
              </div>
              <pre className="max-h-44 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed">
                {logsOpen.text}
              </pre>
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg border border-destructive/30 px-3.5 py-2.5">
            <div className="flex flex-col">
              <span className="font-medium">
                {isManaged
                  ? 'Delete managed machine'
                  : 'Delete scalable machine'}
              </span>
              <span className="text-xs text-muted-foreground">
                {isManaged
                  ? isCloudflare
                    ? 'Destroys the container and permanently deletes its saved snapshots.'
                    : 'Destroys the container and permanently deletes its persistent disk.'
                  : 'Destroys active containers and removes this pool configuration.'}
              </span>
            </div>
            {confirmDelete ? (
              <div className="flex items-center gap-2">
                <Button
                  small
                  kind="danger"
                  disabled={busyAction}
                  onClick={() => void removeMachine()}
                >
                  {busyAction && <Spin size={12} />}
                  Confirm delete
                </Button>
                <Button
                  small
                  kind="second"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                small
                kind="second"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={13} />
                Delete
              </Button>
            )}
          </div>
        </div>
      )}

      {tab === 'env' && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void saveConfig();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name">
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Default working directory">
              <Input
                value={defaultCwd}
                onChange={(e) => setDefaultCwd(e.target.value)}
              />
            </Field>
          </div>

          {isCloudflare && (
            <div className="card flex flex-col gap-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="font-medium">Cloudflare Containers</span>
                  <span className="text-xs text-muted-foreground">
                    Worker endpoint, container tier, and host-only tokens for
                    deploy and admin authentication.
                  </span>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {cfHasAdminToken ? 'Admin token saved' : 'No admin token'} ·{' '}
                  {cfHasApiToken ? 'API token saved' : 'No API token'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Worker name">
                  <Input
                    value={cfWorkerName}
                    placeholder="agent-kit-cf-worker"
                    onChange={(e) => setCfWorkerName(e.target.value)}
                  />
                </Field>
                <Field label="Container tier">
                  <select
                    aria-label="Container tier"
                    className="field"
                    value={cfInstanceType}
                    onChange={(e) => setCfInstanceType(e.target.value)}
                  >
                    {CLOUDFLARE_TIER_OPTIONS.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.text}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Worker URL">
                  <Input
                    value={cfWorkerUrl}
                    placeholder="https://agent-kit-cf-worker.your-subdomain.workers.dev"
                    onChange={(e) => setCfWorkerUrl(e.target.value)}
                  />
                </Field>
                <Field label="Cloudflare Account ID">
                  <Input
                    value={cfAccountId}
                    placeholder="32-char account ID"
                    onChange={(e) => setCfAccountId(e.target.value)}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label="Worker admin token"
                  help="Auto-generated on create; leave blank to keep current secret."
                >
                  <Input
                    type="password"
                    value={cfNewAdminToken}
                    placeholder={
                      cfHasAdminToken
                        ? 'Saved (enter new value to rotate)'
                        : 'Paste Worker ADMIN_TOKEN'
                    }
                    onChange={(e) => setCfNewAdminToken(e.target.value)}
                  />
                </Field>
                <Field
                  label="Cloudflare API token"
                  help="Used by Deploy worker & container (never leaves your host)."
                >
                  <Input
                    type="password"
                    value={cfNewApiToken}
                    placeholder={
                      cfHasApiToken
                        ? 'Saved (enter new value to replace)'
                        : 'Paste Cloudflare API token'
                    }
                    onChange={(e) => setCfNewApiToken(e.target.value)}
                  />
                </Field>
              </div>
            </div>
          )}

          <div className="card flex flex-col gap-3 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <span className="font-medium">
                  {claudeMode === 'persistent'
                    ? 'Claude credentials'
                    : 'Claude proxy credentials'}
                </span>
                <span className="text-xs text-muted-foreground">
                  {claudeMode === 'persistent'
                    ? 'Sign in directly inside this managed machine; login persists on disk across pauses.'
                    : 'Injected by the host egress proxy — never stored inside the container.'}
                </span>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                {claudeMode === 'persistent'
                  ? 'Stored on persistent disk'
                  : claudeProv?.hasSecret
                    ? 'Secret stored on host'
                    : 'No secret stored'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Segments
                label="Claude mode"
                className={SEGMENTS_AUTO}
                options={
                  isManaged
                    ? [
                        { key: 'setup-token', text: 'Setup token' },
                        { key: 'api-key', text: 'API key' },
                        { key: 'persistent', text: 'Persistent login' },
                      ]
                    : [
                        { key: 'setup-token', text: 'Setup token' },
                        { key: 'api-key', text: 'API key' },
                      ]
                }
                value={claudeMode}
                onChange={(k) =>
                  setClaudeMode(k as 'setup-token' | 'api-key' | 'persistent')
                }
              />
              {claudeMode !== 'persistent' && (
                <Input
                  type="password"
                  className="min-w-[220px] flex-1"
                  value={newClaudeToken}
                  placeholder={
                    claudeProv?.hasSecret
                      ? 'Enter new token to rotate…'
                      : 'Paste setup token or API key…'
                  }
                  onChange={(e) => setNewClaudeToken(e.target.value)}
                />
              )}
            </div>
          </div>

          <div className="card flex flex-col gap-3 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-col">
                <span className="font-medium">Outbound proxy &amp; rules</span>
                <span className="text-xs text-muted-foreground">
                  Allowed domains and host-side credential injection rules.
                </span>
              </div>
              <Segments
                label="Egress mode"
                className={SEGMENTS_AUTO}
                options={[
                  { key: 'allowlist', text: 'Allowlist' },
                  { key: 'open', text: 'Open' },
                ]}
                value={egressMode}
                onChange={(k) => setEgressMode(k as 'allowlist' | 'open')}
              />
            </div>

            {rules.length > 0 && (
              <div className="flex flex-col gap-2">
                {rules.map((rule, idx) => (
                  <div
                    key={rule.id}
                    className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-2.5"
                  >
                    <div className="grid grid-cols-[1fr_1.4fr_auto] items-center gap-2">
                      <Input
                        aria-label="Rule name"
                        value={rule.name}
                        placeholder="Rule name"
                        onChange={(e) =>
                          setRules((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, name: e.target.value } : r
                            )
                          )
                        }
                      />
                      <Input
                        aria-label="Allowed hosts"
                        value={ruleHostText[rule.id] ?? rule.hosts.join(', ')}
                        placeholder="api.github.com, registry.npmjs.org"
                        onChange={(e) =>
                          setRuleHostText((prev) => ({
                            ...prev,
                            [rule.id]: e.target.value,
                          }))
                        }
                      />
                      <IconButton
                        icon={Trash2}
                        label={`Remove ${rule.name}`}
                        size={14}
                        onClick={() => {
                          setRules((prev) => prev.filter((_, i) => i !== idx));
                          setRuleHostText((prev) => {
                            const next = { ...prev };
                            delete next[rule.id];
                            return next;
                          });
                        }}
                      />
                    </div>
                    {rule.inject ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="grid grid-cols-3 gap-2">
                          <Input
                            aria-label="Env var"
                            value={rule.inject.envVar}
                            placeholder="GITHUB_TOKEN"
                            onChange={(e) =>
                              setRules((prev) =>
                                prev.map((r, i) =>
                                  i === idx && r.inject
                                    ? {
                                        ...r,
                                        inject: {
                                          ...r.inject,
                                          envVar: e.target.value,
                                        },
                                      }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            aria-label="Placeholder"
                            value={rule.inject.placeholder}
                            placeholder="ghp_akproxy_placeholder"
                            onChange={(e) =>
                              setRules((prev) =>
                                prev.map((r, i) =>
                                  i === idx && r.inject
                                    ? {
                                        ...r,
                                        inject: {
                                          ...r.inject,
                                          placeholder: e.target.value,
                                        },
                                      }
                                    : r
                                )
                              )
                            }
                          />
                          <Input
                            type="password"
                            aria-label="Secret value"
                            value={ruleSecrets[rule.inject.secretKey] ?? ''}
                            placeholder={
                              (rule.inject as { hasSecret?: boolean }).hasSecret
                                ? 'Secret stored (enter to rotate…)'
                                : 'Set secret value…'
                            }
                            onChange={(e) =>
                              setRuleSecrets((prev) => ({
                                ...prev,
                                [rule.inject!.secretKey]: e.target.value,
                              }))
                            }
                          />
                        </div>
                        <button
                          type="button"
                          className="self-start text-xs text-muted-foreground hover:text-destructive-text hover:underline"
                          onClick={() =>
                            setRules((prev) =>
                              prev.map((r, i) => {
                                if (i !== idx) return r;
                                const { inject: _inj, ...rest } = r;
                                return rest;
                              })
                            )
                          }
                        >
                          Remove credential injection
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="self-start text-xs text-muted-foreground hover:text-foreground hover:underline"
                        onClick={() =>
                          setRules((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    inject: {
                                      envVar: 'API_TOKEN',
                                      placeholder: 'akproxy_placeholder',
                                      secretKey: newSecretKey('rule'),
                                      target: 'bearer',
                                    },
                                  }
                                : r
                            )
                          )
                        }
                      >
                        + Add secretless header injection
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <Button
              small
              kind="second"
              className="self-start"
              onClick={addRule}
            >
              <Plus size={13} /> Add egress rule
            </Button>
          </div>

          {isManaged ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                {!isCloudflare && (
                  <>
                    <Field label="CPU cores">
                      <Input
                        type="number"
                        min={0.5}
                        step={0.5}
                        value={cpu}
                        onChange={(e) => setCpu(e.target.value)}
                      />
                    </Field>
                    <Field label="Memory (MB)">
                      <Input
                        type="number"
                        min={128}
                        step={128}
                        value={memoryMb}
                        onChange={(e) => setMemoryMb(e.target.value)}
                      />
                    </Field>
                    <Field label="Persistent disk (GB)">
                      <Input
                        type="number"
                        min={1}
                        max={10000}
                        value={diskGb}
                        onChange={(e) => setDiskGb(e.target.value)}
                      />
                    </Field>
                  </>
                )}
                <Field label="Idle auto-pause (min)">
                  <Input
                    type="number"
                    min={0}
                    max={1440}
                    value={idleSleepMin}
                    onChange={(e) => setIdleSleepMin(e.target.value)}
                  />
                </Field>
                <Field label="Max permission">
                  <select
                    className="field"
                    value={maxPermission}
                    onChange={(e) =>
                      setMaxPermission(e.target.value as PermissionLevel)
                    }
                  >
                    {(
                      ['ask', 'edits', 'auto', 'full'] as PermissionLevel[]
                    ).map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {PERMISSIONS[lvl].label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
                <div className="flex flex-col">
                  <span className="text-xs font-medium">Keep awake</span>
                  <span className="text-xs text-muted-foreground">
                    Skip idle auto-pause while turned on.
                  </span>
                </div>
                <Toggle
                  on={keepAwake}
                  label="Keep awake"
                  onClick={() => setKeepAwake((v) => !v)}
                />
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-3">
                <Field label="Max instances">
                  <Input
                    type="number"
                    min={1}
                    value={maxInstances}
                    onChange={(e) => setMaxInstances(e.target.value)}
                  />
                </Field>
                {!isCloudflare && (
                  <>
                    <Field label="CPU cores">
                      <Input
                        type="number"
                        min={0.5}
                        step={0.5}
                        value={cpu}
                        onChange={(e) => setCpu(e.target.value)}
                      />
                    </Field>
                    <Field label="Memory (MB)">
                      <Input
                        type="number"
                        min={128}
                        step={128}
                        value={memoryMb}
                        onChange={(e) => setMemoryMb(e.target.value)}
                      />
                    </Field>
                  </>
                )}
                <Field label="Idle destroy (sec)">
                  <Input
                    type="number"
                    min={0}
                    value={idleDestroySec}
                    onChange={(e) => setIdleDestroySec(e.target.value)}
                  />
                </Field>
                <Field label="Max lifetime (sec)">
                  <Input
                    type="number"
                    min={0}
                    value={maxLifetimeSec}
                    onChange={(e) => setMaxLifetimeSec(e.target.value)}
                  />
                </Field>
                <Field label="Max permission">
                  <select
                    className="field"
                    value={maxPermission}
                    onChange={(e) =>
                      setMaxPermission(e.target.value as PermissionLevel)
                    }
                  >
                    {(
                      ['ask', 'edits', 'auto', 'full'] as PermissionLevel[]
                    ).map((lvl) => (
                      <option key={lvl} value={lvl}>
                        {PERMISSIONS[lvl].label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-medium">When full</span>
                  <Segments
                    label="When full"
                    className={SEGMENTS_AUTO}
                    options={[
                      { key: 'queue', text: 'Queue' },
                      { key: 'reject', text: 'Reject' },
                    ]}
                    value={whenFull}
                    onChange={(k) => setWhenFull(k as 'queue' | 'reject')}
                  />
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium">Destroy on settle</span>
                  <Toggle
                    on={destroyOnSettle}
                    label="Destroy on settle"
                    onClick={() => setDestroyOnSettle((v) => !v)}
                  />
                </div>
              </div>
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Image tag" help="Optional pre-built image name.">
              <Input
                value={image}
                placeholder="agent-kit-worker:latest"
                onChange={(e) => setImage(e.target.value)}
              />
            </Field>
            <Field
              label="Plain environment variables"
              help="KEY=VALUE per line (never put secrets here)."
            >
              <TextArea
                rows={2}
                value={envText}
                placeholder="NODE_ENV=development"
                onChange={(e) => setEnvText(e.target.value)}
              />
            </Field>
          </div>

          <Field
            label="Custom Dockerfile"
            help="Leave empty to use the bundled Agent Kit worker Dockerfile."
          >
            <TextArea
              rows={3}
              className="font-mono text-xs"
              value={dockerfile}
              placeholder="FROM agent-kit-worker:latest"
              onChange={(e) => setDockerfile(e.target.value)}
            />
          </Field>

          <Field
            label="Setup script"
            help="Runs inside /workspace after container boot."
          >
            <TextArea
              rows={2}
              className="font-mono text-xs"
              value={setupScript}
              placeholder="npm ci"
              onChange={(e) => setSetupScript(e.target.value)}
            />
          </Field>

          <div className="flex items-center gap-3">
            <Button type="submit" disabled={saving || !name.trim()}>
              {saving && <Spin />}
              Save changes
            </Button>
            {savedNotice && (
              <span className="text-xs text-muted-foreground">
                {savedNotice}
              </span>
            )}
            {actionError && (
              <span role="alert" className="text-xs text-destructive-text">
                {actionError}
              </span>
            )}
          </div>
        </form>
      )}

      {tab === 'activity' && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
              <Activity size={13} /> Egress proxy audit log
            </span>
            <Button
              small
              kind="second"
              disabled={loadingActivity}
              onClick={() => void loadUsageAndAudit()}
            >
              <RefreshCw size={12} /> Refresh
            </Button>
          </div>

          {mergedAudit.length === 0 ? (
            <div className="card px-3.5 py-3 text-xs text-muted-foreground">
              No outbound proxy events recorded yet. Requests routed through the
              outbound egress proxy appear here with allow/inject/block
              verdicts.
            </div>
          ) : (
            <ul className="card max-h-56 overflow-auto">
              {mergedAudit.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center gap-2.5 border-t px-3 py-2 text-xs first:border-t-0"
                >
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                      entry.action === 'blocked'
                        ? 'bg-destructive/15 text-destructive-text'
                        : entry.action === 'injected'
                          ? 'bg-info/15 text-info-text'
                          : 'bg-success/15 text-foreground'
                    }`}
                  >
                    {entry.action}
                  </span>
                  <span className="font-mono text-muted-foreground">
                    {entry.method}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono">
                    {entry.host}
                    {entry.path}
                  </span>
                  {entry.ruleName && (
                    <span className="truncate text-muted-foreground">
                      {entry.ruleName}
                    </span>
                  )}
                  <span className="shrink-0 text-muted-foreground">
                    {dayAndTime(entry.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium uppercase tracking-[0.04em] text-muted-foreground">
              Usage history
            </span>
            {!usage?.history.length ? (
              <div className="card px-3.5 py-3 text-xs text-muted-foreground">
                No turns recorded on this {isManaged ? 'managed' : 'scalable'}{' '}
                machine yet.
              </div>
            ) : (
              <ul className="card max-h-52 overflow-auto">
                {usage.history.map((row) => (
                  <li
                    key={row.id}
                    className="flex items-center justify-between gap-3 border-t px-3.5 py-2 text-xs first:border-t-0"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-medium">
                        {agentName(row.agent as 'claude') ?? row.agent}
                      </span>
                      {row.model && (
                        <span className="truncate text-muted-foreground">
                          {row.model}
                        </span>
                      )}
                    </div>
                    <span className="text-muted-foreground">
                      {row.inputTokens.toLocaleString()} tokens ·{' '}
                      {dayAndTime(row.recordedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
