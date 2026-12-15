import type { Device } from '@agent-kit/protocol';
import { ChevronRight, CircleAlert, Laptop, Monitor, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { MachineIcon } from './places.tsx';
import { Button, Dialog, IconButton, WithCode } from './ui.tsx';
import { count, listOf } from './words.ts';
import { computer } from './computer.ts';

type Lists = Record<string, Device[] | undefined>;

/** `2 days ago`, for a device that is not connected now. */
export function seenText(time: number | null, now = Date.now()) {
  if (!time) return 'Never used';
  const minutes = Math.floor((now - time) / 60_000);
  const ago = (n: number, unit: string) => `Last seen ${count(n, unit)} ago`;
  if (minutes < 1) return 'Last seen just now';
  if (minutes < 60) return ago(minutes, 'minute');
  if (minutes < 1440) return ago(Math.floor(minutes / 60), 'hour');
  return ago(Math.floor(minutes / 1440), 'day');
}

const added = (time: number) =>
  `Added ${new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;

/** This app first, then the other apps, then the machines. */
const order = (list: Device[]) =>
  [...list].sort(
    (a, b) =>
      Number(Boolean(b.current)) - Number(Boolean(a.current)) ||
      Number(a.kind === 'machine') - Number(b.kind === 'machine') ||
      a.createdAt - b.createdAt
  );

/** A service from before the list knew which app asks. */
const older = (list: Device[]) => list.some((d) => d.current === undefined);

/** What may use each machine: other apps and other machines. */
export function Access({
  clients,
  onWorksWith,
}: {
  clients: Client[];
  onWorksWith: (client: Client) => void;
}) {
  const attempt = useAttempt();
  const answering = clients.filter((c) => c.state === 'online');
  const [lists, setLists] = useState<Lists>({});
  const [asking, setAsking] = useState<[Client, Device] | null>(null);
  /** After a removal: the same name elsewhere. */
  const [also, setAlso] = useState<[Client, Device] | null>(null);

  const load = useCallback(async (client: Client) => {
    const { devices } = await client.call<{ devices: Device[] }>(
      'GET',
      'devices'
    );
    setLists((before) => ({ ...before, [client.connection.id]: devices }));
    return devices;
  }, []);
  const ids = answering.map((c) => c.connection.id).join();
  useEffect(
    () => {
      for (const client of answering) void load(client).catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again when another answers
    [ids, load]
  );

  const remove = async (client: Client, device: Device) => {
    setAsking(null);
    setAlso(null);
    const done = await attempt(
      client.call('DELETE', `devices/${device.id}`).then(() => load(client))
    );
    if (!done) return;
    // A lost computer has access to more machines, known there by the same name.
    for (const other of answering) {
      if (other === client) continue;
      const list = lists[other.connection.id] ?? [];
      const same = list.find((d) => d.name === device.name && !d.current);
      if (same) return setAlso([other, same]);
    }
  };

  const away = clients.filter(
    (c) => c.state !== 'online' && c.state !== 'mismatch'
  );
  const outdated = clients.filter((c) => c.state === 'mismatch');
  const missing = [...away, ...outdated];
  return (
    <div className="flex flex-col gap-4">
      {also && (
        <AlsoThere
          client={also[0]}
          device={also[1]}
          linked={also[0].machine?.peers.includes(also[1].name) ?? false}
          onRemove={() => void remove(...also)}
          onWorksWith={() => onWorksWith(also[0])}
          onClose={() => setAlso(null)}
        />
      )}
      {answering.map((client) => {
        const list = lists[client.connection.id];
        return (
          <section key={client.connection.id} className="flex flex-col gap-2">
            <h3 className="flex items-center gap-2 px-1 text-[13px]">
              <MachineIcon client={client} size={14} />
              <span className="font-medium">{client.name}</span>
              {client.local && (
                <span className="text-xs text-muted-foreground">
                  This {computer()}
                </span>
              )}
            </h3>
            {!list ? (
              <div className="card px-3.5 py-3 text-muted-foreground">
                Looking…
              </div>
            ) : list.length === 0 ? (
              <div className="card px-3.5 py-3 text-muted-foreground">
                Only this computer’s own app can use {client.name}.
              </div>
            ) : (
              <ul
                className="card"
                aria-label={`Who has access to ${client.name}`}
              >
                {order(list).map((device) => (
                  <DeviceRow
                    key={device.id}
                    device={device}
                    linked={
                      client.machine?.peers.includes(device.name) ?? false
                    }
                    onRemove={() => setAsking([client, device])}
                    onWorksWith={() => onWorksWith(client)}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {missing.length > 0 && (
        <p className="px-1 text-xs text-muted-foreground">
          <WithCode
            text={`${[
              away.length > 0 &&
                `${listOf(away.map((c) => c.name))} ${away.length > 1 ? 'do' : 'does'} not answer`,
              outdated.length > 0 &&
                `${listOf(outdated.map((c) => c.name))} ${outdated.length > 1 ? 'need' : 'needs'} an update`,
            ]
              .filter(Boolean)
              .join(
                ', and '
              )}. Access can be removed only while a machine answers. Or run \`agent-kit devices\` on ${missing.length > 1 ? 'them' : 'it'}.`}
          />
        </p>
      )}
      {asking && (
        <RemoveDevice
          client={asking[0]}
          device={asking[1]}
          maybeThis={
            older(lists[asking[0].connection.id] ?? []) &&
            asking[1].kind === 'app' &&
            asking[1].name === window.desktop.computer
          }
          onRemove={() => void remove(...asking)}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

function DeviceRow({
  device,
  linked,
  onRemove,
  onWorksWith,
}: {
  device: Device;
  linked: boolean;
  onRemove: () => void;
  onWorksWith: () => void;
}) {
  const Icon = device.kind === 'machine' ? Monitor : Laptop;
  const name = (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">{device.name}</span>
      {device.kind === 'app' && (
        <span className="text-xs text-muted-foreground">
          {added(device.createdAt)}
        </span>
      )}
    </span>
  );
  const icon = (
    <Icon
      size={16}
      strokeWidth={1.75}
      className="shrink-0 text-muted-foreground"
    />
  );
  if (device.kind === 'machine' && linked)
    return (
      <li className="border-t first:border-t-0">
        <button
          type="button"
          className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left hover:bg-accent/50"
          onClick={onWorksWith}
        >
          {icon}
          {name}
          <span className="text-xs text-muted-foreground">
            Works with this machine
          </span>
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className="text-muted-foreground"
          />
        </button>
      </li>
    );
  const state =
    device.kind === 'machine' ? (
      'May still start threads here'
    ) : device.current ? (
      'This app'
    ) : device.connected ? (
      <span className="flex items-center gap-1.5">
        <span className="size-1.5 rounded-full bg-success" aria-hidden />
        Connected now
      </span>
    ) : (
      seenText(device.lastSeen)
    );
  return (
    <li className="flex items-center gap-2.5 border-t px-3.5 py-3 first:border-t-0">
      {icon}
      {name}
      <span className="text-xs text-muted-foreground">{state}</span>
      {!device.current && (
        <Button small kind="second" onClick={onRemove}>
          Remove
        </Button>
      )}
    </li>
  );
}

function RemoveDevice({
  client,
  device,
  maybeThis,
  onRemove,
  onClose,
}: {
  client: Client;
  device: Device;
  maybeThis: boolean;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={`Remove ${device.name} from ${client.name}?`}
      onClose={onClose}
      buttons={
        <>
          <Button kind="second" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button kind="danger" onClick={onRemove}>
            Remove
          </Button>
        </>
      }
    >
      <p>
        {device.kind === 'machine'
          ? `${device.name} can no longer start threads on ${client.name}.`
          : `The app there loses its access at once. The threads on ${client.name} go on.`}
        {maybeThis && ' This may be the app you are using.'}
      </p>
    </Dialog>
  );
}

function AlsoThere({
  client,
  device,
  linked,
  onRemove,
  onWorksWith,
  onClose,
}: {
  client: Client;
  device: Device;
  linked: boolean;
  onRemove: () => void;
  onWorksWith: () => void;
  onClose: () => void;
}) {
  const machine = device.kind === 'machine';
  return (
    <div className="banner" role="status">
      <CircleAlert size={16} strokeWidth={1.75} className="text-warning-text" />
      <span className="min-w-0 flex-1 py-1">
        {machine
          ? `${device.name} is also linked to ${client.name}.`
          : `${device.name} also has access to ${client.name}.`}
      </span>
      {machine && linked ? (
        <Button small kind="second" onClick={onWorksWith}>
          Works with…
        </Button>
      ) : (
        <Button small kind="second" onClick={onRemove}>
          Remove there too
        </Button>
      )}
      <IconButton icon={X} label="Close" onClick={onClose} />
    </div>
  );
}
