import {
  PROTOCOL_VERSION,
  toAddress,
  type AgentInfo,
  type Pair,
  type Paired,
  type PermissionLevel,
  type Sender,
} from '@agent-kit/protocol';
import type { Auth } from './auth.ts';
import { message, newId, UserError } from './common.ts';
import type { Db } from './db.ts';
import type { Events } from './events.ts';

// The services on other machines. Each side has a token for the other, which
// opens the calls below and nothing else. What must arrive goes through the
// outbox: it is sent again until the other side has it.

const TIMEOUT = 20_000;
const RETRY = [2_000, 5_000, 15_000, 30_000, 60_000];
/** No connection was made, so nothing was asked. */
const NEVER_THERE = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
];
const KEEP_DELIVERED = 60 * 24 * 60 * 60_000;
/** How long a renaming waits for each linked machine. */
const ASK_BEFORE_RENAME = 5_000;
/** What a service answers when a call names a thread of another machine. */
export const NOT_ITS_THREAD = 'A machine can only speak for its own threads.';

/** What a machine tells its peers about itself. */
export interface PeerInfo {
  name: string;
  agents: Pick<AgentInfo, 'kind' | 'name' | 'problem' | 'models'>[];
  /** The names it had before. Its old thread addresses still lead to it. */
  formerNames?: string[];
  /** It follows another machine's new name. An older service does not. */
  renames?: true;
}

/** What `agent-kit service install <name>` allows. */
export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface PeerMessage {
  id: string;
  /** A thread's id on the receiving machine. */
  to: string;
  text: string;
  from: Sender;
  /** What its thread may do. An older service does not say it. */
  permission?: PermissionLevel;
}

/** The peer cannot be used now. It may work later. */
export class Unreachable extends UserError {
  /** It may have done what it was asked to do. */
  unsure: boolean;
  constructor(message: string, unsure: boolean) {
    super(message, 503);
    this.unsure = unsure;
  }
}

interface Peer {
  name: string;
  address: string;
  token: string;
  deviceId: string;
}

export interface PeerDeps {
  db: Db;
  auth: Auth;
  info: () => PeerInfo;
  address: () => string | null;
  /** The list of peers, or what is known about one, is different now. */
  onChange: () => void;
  /** A message can never arrive: its thread or the machine is gone. */
  onLost: (message: PeerMessage, peer: string, reason: string) => void;
  /** A linked machine has another name now. */
  onRenamed: (before: string, after: string) => void;
  log: (line: string) => void;
  event: Events['event'];
  /** Shorter waits in tests. */
  retryMs?: number[];
}

export type Peers = ReturnType<typeof createPeers>;

export function createPeers(deps: PeerDeps) {
  const { db, auth, log, event } = deps;
  const retryMs = deps.retryMs ?? RETRY;
  const known = new Map<string, PeerInfo>();
  const timers = new Map<string, NodeJS.Timeout>();
  const attempts = new Map<string, number>();
  const sending = new Set<string>();
  /** Did not answer when it was last asked. */
  const away = new Set<string>();
  let closed = false;

  const toPeer = (row: Record<string, unknown>): Peer => ({
    name: row.name as string,
    address: row.address as string,
    token: row.token as string,
    deviceId: row.device_id as string,
  });
  const list = () => db.all('SELECT * FROM peers ORDER BY name').map(toPeer);
  const find = (name: string) => {
    const row = db.one(
      'SELECT * FROM peers WHERE name = ? COLLATE NOCASE',
      name
    );
    return row ? toPeer(row) : null;
  };

  // --- names that a linked machine had before, and whether it knows renaming

  const stored = <T>(key: string, empty: T): T =>
    JSON.parse(db.getMeta(key) ?? JSON.stringify(empty)) as T;
  const formerOf = () =>
    stored<Record<string, string[]>>('peerFormerNames', {});
  const renaming = () => new Set(stored<string[]>('peerRenames', []));
  const keep = (key: string, value: unknown) =>
    db.setMeta(key, JSON.stringify(value));
  /** The present name of a linked machine, also when it is called by an old one. */
  const current = (name: string) => {
    const now = find(name);
    if (now) return now.name;
    const low = name.toLowerCase();
    const [found] = Object.entries(formerOf()).find(([, names]) =>
      names.some((n) => n.toLowerCase() === low)
    ) ?? [null];
    return found && find(found) ? found : null;
  };

  /** A linked machine calls itself otherwise: its token says that it is the same. */
  const renamed = (deviceId: string, name: string) => {
    const peer = list().find((p) => p.deviceId === deviceId);
    if (!peer || peer.name === name) return;
    const taken =
      (find(name) && find(name)!.deviceId !== deviceId) ||
      name.toLowerCase() === deps.info().name.toLowerCase();
    if (!MACHINE_NAME.test(name) || taken) {
      log(`${peer.name} calls itself ${name}, which is not allowed here.`);
      return;
    }
    const before = peer.name;
    const former = formerOf();
    former[name] = [
      ...new Set([...(former[before] ?? []), ...(former[name] ?? []), before]),
    ].filter((n) => n !== name);
    delete former[before];
    const knows = renaming();
    if (knows.delete(before)) knows.add(name);
    db.transaction(() => {
      db.run('UPDATE peers SET name = ? WHERE name = ?', name, before);
      db.run('UPDATE outbox SET peer = ? WHERE peer = ?', name, before);
      auth.renameDevice(deviceId, name);
      keep('peerFormerNames', former);
      keep('peerRenames', [...knows]);
    });
    const info = known.get(before);
    known.delete(before);
    if (info) known.set(name, { ...info, name });
    if (away.delete(before)) away.add(name);
    const timer = timers.get(before);
    if (timer) clearTimeout(timer);
    timers.delete(before);
    attempts.delete(before);
    log(`${before} is called ${name} now.`);
    deps.onRenamed(before, name);
    deps.onChange();
    void flush(name);
  };

  const request = async <T>(
    {
      name,
      address,
      token,
    }: Pick<Peer, 'name' | 'address'> & {
      token?: string;
    },
    method: string,
    path: string,
    body?: object,
    timeout = TIMEOUT
  ): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`${address}/api/v1/${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-agent-kit-protocol': String(PROTOCOL_VERSION),
          // The token says who calls; this says how it is called now.
          'x-agent-kit-machine': deps.info().name,
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const { code = '' } = ((error as Error).cause ?? {}) as { code?: string };
      throw new Unreachable(
        `${name} does not answer. It may be asleep.`,
        !NEVER_THERE.includes(code)
      );
    }
    const value = (await response.json().catch(() => null)) as
      | (T & { error?: string })
      | null;
    if (response.ok && value) return value;
    const reason = value?.error ?? `${name} answered ${response.status}.`;
    // 409: another version. It works again after an update.
    if (response.status >= 500 || response.status === 409 || !value)
      throw new Unreachable(reason, response.status !== 409);
    if (response.status === 401)
      throw new UserError(`${name} does not work with this machine any more.`);
    // An older service there did not follow this machine's new name.
    if (response.status === 403 && reason === NOT_ITS_THREAD) {
      const knows = renaming();
      if (knows.delete(name)) {
        keep('peerRenames', [...knows]);
        deps.onChange();
      }
      const { name: me, formerNames = [] } = deps.info();
      const back = formerNames.at(-1);
      throw new UserError(
        `${name} does not know this machine as ${me}: it runs an older Agent Kit. Update Agent Kit on ${name}${back ? `, or rename this machine back to ${back}` : ''}.`,
        409
      );
    }
    throw new UserError(reason, response.status);
  };

  const learn = async (peer: Peer, timeout = TIMEOUT) => {
    const info = await request<PeerInfo>(
      peer,
      'GET',
      'peer',
      undefined,
      timeout
    );
    if (info.name !== peer.name) {
      renamed(peer.deviceId, info.name);
      if (!find(info.name)) return;
      peer = find(info.name)!;
    }
    const knows = renaming();
    if (Boolean(info.renames) !== knows.has(peer.name)) {
      if (info.renames) knows.add(peer.name);
      else knows.delete(peer.name);
      keep('peerRenames', [...knows]);
    }
    const changed =
      JSON.stringify(known.get(peer.name)) !== JSON.stringify(info);
    known.set(peer.name, info);
    if (changed) deps.onChange();
  };

  // --- the outbox

  const waiting = (peer: string) =>
    db
      .all(
        'SELECT * FROM outbox WHERE peer = ? ORDER BY created_at, rowid',
        peer
      )
      .map((row) => JSON.parse(row.body as string) as PeerMessage);

  /** Sends what waits for a peer, in order. One at a time. */
  const flush = async (name: string) => {
    if (closed || sending.has(name)) return;
    const peer = find(name);
    if (!peer) return;
    const timer = timers.get(name);
    if (timer) clearTimeout(timer);
    timers.delete(name);
    sending.add(name);
    try {
      for (let next = waiting(name)[0]; next; next = waiting(name)[0]) {
        try {
          await request(peer, 'POST', 'peer/message', next);
        } catch (error) {
          if (closed) return;
          if (error instanceof Unreachable) {
            const attempt = attempts.get(name) ?? 0;
            attempts.set(name, attempt + 1);
            const wait = retryMs[Math.min(attempt, retryMs.length - 1)]!;
            timers.set(
              name,
              setTimeout(() => void flush(name), wait)
            );
            return;
          }
          deps.onLost(next, name, message(error));
        }
        if (closed) return;
        attempts.delete(name);
        db.run('DELETE FROM outbox WHERE id = ?', next.id);
      }
    } finally {
      sending.delete(name);
    }
  };

  const post = (peer: string, body: PeerMessage) => {
    db.run(
      'INSERT OR IGNORE INTO outbox VALUES (?, ?, ?, ?)',
      body.id,
      peer,
      JSON.stringify(body),
      Date.now()
    );
    void flush(peer);
  };

  // --- linking two machines

  const save = (peer: Peer) => {
    const before = find(peer.name);
    if (before && before.deviceId !== peer.deviceId)
      auth.revoke(before.deviceId);
    db.run('DELETE FROM peers WHERE name = ?', peer.name);
    db.run(
      'INSERT INTO peers VALUES (?, ?, ?, ?)',
      peer.name,
      peer.address,
      peer.token,
      peer.deviceId
    );
    deps.onChange();
  };

  const forget = (peer: Peer) => {
    db.run('DELETE FROM peers WHERE name = ?', peer.name);
    auth.revoke(peer.deviceId);
    known.delete(peer.name);
    away.delete(peer.name);
    for (const lost of waiting(peer.name))
      deps.onLost(lost, peer.name, `${peer.name} was disconnected.`);
    db.run('DELETE FROM outbox WHERE peer = ?', peer.name);
    const former = formerOf();
    delete former[peer.name];
    keep('peerFormerNames', former);
    const knows = renaming();
    knows.delete(peer.name);
    keep('peerRenames', [...knows]);
    deps.onChange();
  };

  /** Asks a peer how it is, and sends what waits for it. */
  const look = async (peer: Peer) => {
    try {
      await learn(peer);
      if (away.delete(peer.name)) event('machine back');
    } catch (error) {
      log(`${peer.name}: ${message(error)}`);
      // Said once, and again when it is back.
      if (closed || away.has(peer.name)) return;
      away.add(peer.name);
      const code = error instanceof Unreachable ? 'no answer' : 'refused';
      event('machine away', { code });
    }
    void flush(peer.name);
  };
  const looking = new Set<string>();

  const checkName = (name: string) => {
    if (name.toLowerCase() === deps.info().name.toLowerCase())
      throw new UserError(
        `Both machines are called ${name}. Give one of them another name: agent-kit service install <name>.`
      );
  };

  return {
    list: () => list().map((peer) => peer.name),
    has: (name: string) => Boolean(find(name)),
    /** What is known about the peers that have answered. */
    infos: () => list().flatMap((peer) => known.get(peer.name) ?? []),
    post,

    /** Connects this machine with the one that printed `code`, both ways. */
    async add(typed: string, code: string) {
      const own = deps.address();
      if (!own)
        throw new UserError(
          'Other machines cannot reach this one. `agent-kit status` says why.'
        );
      const address = toAddress(typed, own);
      if (!address) throw new UserError(`${typed} is not an address.`);
      const device = auth.addDevice(address, 'machine');
      try {
        const pair: Pair = {
          code,
          name: deps.info().name,
          machine: { address: own, token: device.token },
        };
        const { token, machine } = await request<Paired>(
          { name: address, address },
          'POST',
          'pair',
          pair
        );
        checkName(machine);
        auth.renameDevice(device.id, machine);
        save({ name: machine, address, token, deviceId: device.id });
        void learn(find(machine)!).catch(() => {});
        return machine;
      } catch (error) {
        auth.revoke(device.id);
        throw error;
      }
    },
    /** The other side of `add`, after the code was checked. */
    async accept({ name, machine }: Pair) {
      const { address, token } = machine!;
      checkName(name);
      try {
        // Reports would never arrive if only one direction worked.
        await request({ name, address, token }, 'GET', 'peer');
      } catch (error) {
        throw new UserError(
          `${deps.info().name} cannot reach ${name} at ${address}: ${message(error)}`
        );
      }
      const device = auth.addDevice(name, 'machine');
      save({ name, address, token, deviceId: device.id });
      void learn(find(name)!).catch(() => {});
      return device.token;
    },
    async remove(name: string) {
      const peer = find(name);
      if (!peer) throw new UserError(`${name} is not connected.`, 404);
      // When it is away, it finds out at its next call.
      await request(peer, 'DELETE', 'peer').catch(() => {});
      forget(peer);
    },
    /** A peer, or the person at the machine, ended the connection. */
    dropDevice(deviceId: string) {
      const peer = list().find((p) => p.deviceId === deviceId);
      if (peer) forget(peer);
    },
    nameOf: (deviceId: string) =>
      list().find((p) => p.deviceId === deviceId)?.name ?? null,
    current,
    renamed,
    /** Linked machines that would lose this one if it had another name. */
    tooOld: () => {
      const knows = renaming();
      return list()
        .map((p) => p.name)
        .filter((name) => !knows.has(name));
    },

    /** Runs a tool there, for a thread here. */
    call: async <T>(name: string, body: object): Promise<T> =>
      request<T>(find(name)!, 'POST', 'peer/tool', body),

    /** Replicates a channel message and optionally wakes a remote agent there. */
    sendChannelMessage: async <T>(name: string, body: object): Promise<T> =>
      request<T>(find(name)!, 'POST', 'peer/channel-message', body),

    newMessageId: () => newId('m', 20),
    /** It called, so it is there: what waits for it can go now. */
    awake(name: string) {
      const peer = find(name);
      // It may have been updated, or it was away: what it is now counts.
      if (peer && (away.has(name) || !renaming().has(name))) {
        if (looking.has(name)) return;
        looking.add(name);
        void look(peer).finally(() => looking.delete(name));
      } else if (timers.has(name)) void flush(name);
    },
    /**
     * Asks every linked machine now, not what an earlier look found. Those
     * that would lose this machine under another name, and those that do not
     * answer.
     */
    async beforeRename() {
      const old: string[] = [];
      const silent: string[] = [];
      await Promise.all(
        list().map(async (peer) => {
          try {
            await learn(peer, ASK_BEFORE_RENAME);
          } catch {
            silent.push(peer.name);
            return;
          }
          const name = current(peer.name) ?? peer.name;
          if (!renaming().has(name)) old.push(name);
        })
      );
      return { old: old.sort(), silent: silent.sort() };
    },
    /** Looks at every peer again, and sends what waits. */
    async refresh() {
      db.run(
        'DELETE FROM delivered WHERE created_at < ?',
        Date.now() - KEEP_DELIVERED
      );
      await Promise.all(list().map(look));
    },
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}
