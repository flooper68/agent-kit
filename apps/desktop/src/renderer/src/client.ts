import {
  ALIVE_MS,
  findIn,
  mergeProjectNote,
  mergeReactions,
  mergeSeenBy,
  PROTOCOL_VERSION,
  WS_PROTOCOL,
  type AgentInfo,
  type Attachment,
  type ChannelMessage,
  type EgressAuditEntry,
  type ElasticInstance,
  type ElasticMachine,
  type FindResult,
  type Item,
  type Machine,
  type PortForward,
  type ProjectNote,
  type ServerEvent,
  type Settings,
  type StartThread,
  type Thread,
} from '@agent-kit/protocol';
import type { Connection } from '../../shared.ts';
import { readStored } from './hooks.ts';
import { computer } from './computer.ts';

/** Something React can watch: it changes, and says so at most 30 times a second. */
export class Signal {
  version = 0;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  bump() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.version++;
      for (const listener of [...this.listeners]) listener();
    }, 33);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  read = () => this.version;
}

export interface Timeline {
  items: Map<string, Item>;
  loaded: boolean;
  changed: Signal;
}

/** What the marks of a provider need to know. */
export type Reported = Pick<
  AgentInfo,
  'kind' | 'installed' | 'signedIn' | 'problem' | 'plan' | 'off'
> & { windows?: AgentInfo['windows'] };
/** What a machine said about its agents, kept for when it is away. */
type Seen = { at: number; checkedAt?: number | null; agents: Reported[] };
/** A large file takes a while. */
const FILE_MS = 10 * 60_000;
/** How long a message without an answer is sent again as the same one. */
export const AGAIN = 15 * 60_000;
const seenKey = (id: string) => `seen/${id}`;
/** What it said last about the history of its programs. */
export const usageKey = (id: string) => `usage/${id}`;

/**
 * A service from before version 0.2, with the same protocol: it cannot rename,
 * nor change waiting messages. It does not say its machine's former names.
 */
export const isOlder = (machine: { formerNames?: string[] } | null) =>
  Boolean(machine) && machine!.formerNames === undefined;
/** Settings that it has not got yet. */
const wantedKey = (id: string) => `wanted/${id}`;

const SILENCE_MS = ALIVE_MS * 2.5;

export type ClientState =
  | 'connecting'
  | 'online'
  | 'offline'
  /** The service does not know this app's token. */
  | 'refused'
  /** The service and the app speak different versions. */
  | 'mismatch';

/** Everything the app knows about one machine, kept current by its WebSocket. */
export class Client {
  state: ClientState = 'connecting';
  machine: Machine | null = null;
  /** When it was last heard of, while it is away. */
  lastSeen: number | null = null;
  /** When it began to be away. */
  since = Date.now();
  /** Which side is older, when the two speak different versions. */
  older: 'service' | 'app' | null = null;
  readonly threads = new Map<string, Thread>();
  /** The thread list, the machine and the connection. */
  readonly changed = new Signal();
  readonly channelChanged = new Signal();
  readonly noteChanged = new Signal();
  readonly elasticChanged = new Signal();
  readonly elasticMachines = new Map<string, ElasticMachine>();
  readonly elasticInstances = new Map<string, ElasticInstance>();
  readonly elasticBuildLogs = new Map<string, string[]>();
  readonly elasticBuilding = new Map<string, boolean>();
  readonly elasticAudit = new Map<string, EgressAuditEntry[]>();
  private channelMessages = new Map<string, Map<string, ChannelMessage>>();
  private projectNotes = new Map<string, Map<string, ProjectNote>>();
  private forwardsList: PortForward[] = [];
  private forwardPorts = new Map<string, number>();
  private forwardSyncGen = 0;
  private hasSyncedForwards = false;
  /** Called for every change of a thread, also one missed while disconnected. */
  onStatus: (thread: Thread, before: Thread | undefined) => void = () => {};

  private timelines = new Map<string, Timeline>();
  private images = new Map<string, Promise<string>>();
  private seq = 0;
  private socket: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private silence: ReturnType<typeof setTimeout> | null = null;
  private wait = 500;
  private closed = false;
  private asked = 0;

  constructor(
    public connection: Connection,
    /** Reads the connection again, in case the service was installed anew. */
    private renew: () => Promise<Connection | undefined>
  ) {
    this.seen = readStored<Seen | null>(seenKey(connection.id), null);
    this.lastSeen = this.seen?.at ?? null;
    this.wanted = readStored<Partial<Settings> | null>(
      wantedKey(connection.id),
      null
    );
    void this.connect();
  }

  private seen: Seen | null;
  /** The agents there, or what was last known about them. */
  get agents(): Reported[] {
    return this.machine?.agents ?? this.seen?.agents ?? [];
  }
  /** When its programs were asked last. */
  get checkedAt() {
    return this.machine?.checkedAt ?? this.seen?.checkedAt ?? null;
  }
  private remember() {
    if (!this.machine?.agents.length) return;
    this.seen = {
      at: Date.now(),
      checkedAt: this.machine.checkedAt,
      agents: this.machine.agents.map(
        ({ kind, installed, signedIn, problem, plan, off, windows }) => ({
          kind,
          installed,
          signedIn,
          problem,
          plan,
          off,
          windows,
        })
      ),
    };
    localStorage.setItem(
      seenKey(this.connection.id),
      JSON.stringify(this.seen)
    );
  }
  /** The machine was removed from the app. */
  forget() {
    localStorage.removeItem(seenKey(this.connection.id));
    localStorage.removeItem(usageKey(this.connection.id));
    localStorage.removeItem(wantedKey(this.connection.id));
  }

  /**
   * What a person chose for all machines while this one was away. It is written
   * down, because the app may be closed before the machine is back.
   */
  private wanted: Partial<Settings> | null;
  private want(wanted: Partial<Settings> | null) {
    this.wanted = wanted;
    const key = wantedKey(this.connection.id);
    if (wanted) localStorage.setItem(key, JSON.stringify(wanted));
    else localStorage.removeItem(key);
  }
  /** Changes settings now, or when the machine is back. Throws when it refuses. */
  async set(change: Partial<Settings>) {
    this.want({ ...this.wanted, ...change });
    if (this.state === 'online') await this.deliver();
  }
  private async deliver() {
    const { wanted } = this;
    if (!wanted) return;
    try {
      await this.call('PATCH', 'machine', wanted);
    } catch (error) {
      // Without an answer it may not have them, so they are sent again.
      if (!(error as { status?: number }).status) return;
      if (this.wanted === wanted) this.want(null);
      throw error;
    }
    // Something newer may have been chosen meanwhile. That is on its way itself.
    if (this.wanted === wanted) this.want(null);
  }

  /** The service on this computer, and not one reached over the network. */
  get local() {
    return this.connection.id === 'local';
  }
  get name() {
    return (
      this.machine?.name ??
      (this.local
        ? `This ${computer()}`
        : (localStorage.getItem(`machine-name:${this.connection.id}`) ??
          this.connection.id))
    );
  }

  // --- requests

  private async fetch(path: string, init: RequestInit = {}) {
    const response = await fetch(`${this.connection.url}/api/v1/${path}`, {
      signal: AbortSignal.timeout(60_000),
      ...init,
      headers: {
        authorization: `Bearer ${this.connection.token}`,
        ...init.headers,
      },
    }).catch(() => {
      throw new Error(`${this.name} does not answer.`);
    });
    if (response.ok) return response;
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw Object.assign(
      new Error(body?.error ?? `The service answered ${response.status}.`),
      { status: response.status }
    );
  }

  async call<T>(
    method: string,
    path: string,
    body?: object,
    timeout = 60_000
  ): Promise<T> {
    const response = await this.fetch(path, {
      method,
      signal: AbortSignal.timeout(timeout),
      ...(body && {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
    });
    return (await response.json()) as T;
  }

  /**
   * Sends something that must not happen twice. Without an answer it may have
   * arrived, so the same thing has the same number when it is sent again.
   * Whether a message steers or waits (`how`, also in a new thread's message)
   * is not part of what it is: it follows whether a turn runs, and a turn may
   * start or end before it is sent again. After {@link AGAIN} the same text is
   * a new message: the service keeps the numbers it has seen for long, and
   * would drop it without a word (QA-63).
   */
  async once<T>(path: string, body: object, slot?: string): Promise<T> {
    const key = `unanswered/${this.connection.id}/${slot ?? path}`;
    const what = JSON.stringify(body, (k, v: unknown) =>
      k === 'how' ? undefined : v
    );
    const stored = readStored<{ what: string; id: string; at?: number } | null>(
      key,
      null
    );
    const before =
      stored?.at && Date.now() - stored.at < AGAIN && stored.what === what
        ? stored
        : null;
    const id = before ? before.id : crypto.randomUUID();
    const at = before ? before.at : Date.now();
    localStorage.setItem(key, JSON.stringify({ what, id, at }));
    const answer = await this.call<T>('POST', path, { ...body, id });
    localStorage.removeItem(key);
    return answer;
  }

  start = async (body: StartThread, slot?: string) => {
    const thread = await this.once<Thread>('threads', body, slot);
    this.putThread(thread);
    return thread;
  };

  /** Asks the agents again what they have, now and then. The answer is sent. */
  refresh() {
    if (Date.now() - this.asked < 60_000) return;
    this.asked = Date.now();
    this.call('GET', 'machine?refresh').catch(() => {});
  }

  async upload(file: Blob, name: string, stop?: AbortSignal) {
    const late = AbortSignal.timeout(FILE_MS);
    const response = await this.fetch('files', {
      method: 'POST',
      body: file,
      signal: stop ? AbortSignal.any([stop, late]) : late,
      headers: {
        'content-type': file.type || 'application/octet-stream',
        'x-file-name': encodeURIComponent(name),
      },
    });
    return (await response.json()) as Attachment;
  }

  async file(id: string) {
    const signal = AbortSignal.timeout(FILE_MS);
    return (await this.fetch(`files/${id}`, { signal })).blob();
  }

  /** A file that an agent named, as it is now. */
  async fileAt(thread: string, path: string, limit = Infinity) {
    const stop = new AbortController();
    const response = await this.fetch(
      `threads/${thread}/file?path=${encodeURIComponent(path)}`,
      { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(FILE_MS)]) }
    ).catch((error: Error & { status?: number }) => {
      if (error.status === 404)
        error.message = `Update Agent Kit on ${this.name} to open its files.`;
      throw error;
    });
    if (Number(response.headers.get('content-length')) > limit) {
      stop.abort();
      throw Object.assign(new Error('It is too large.'), { status: 413 });
    }
    return response.blob().catch(() => {
      throw new Error(`${this.name} does not answer.`);
    });
  }

  /** An address the page can show. Kept, because images do not change. */
  image(id: string) {
    let url = this.images.get(id);
    if (!url) {
      url = this.file(id).then((blob) => URL.createObjectURL(blob));
      url.catch(() => this.images.delete(id));
      this.images.set(id, url);
    }
    return url;
  }

  // --- what the app shows

  timeline(threadId: string): Timeline {
    let timeline = this.timelines.get(threadId);
    if (!timeline) {
      timeline = { items: new Map(), loaded: false, changed: new Signal() };
      this.timelines.set(threadId, timeline);
      void this.loadItems(threadId, timeline);
    }
    return timeline;
  }

  private async loadItems(threadId: string, timeline: Timeline) {
    try {
      const { items } = await this.call<{ items: Item[] }>(
        'GET',
        // Long texts of tools come when a step is opened.
        `threads/${threadId}/items?short`
      );
      for (const item of items) this.putItem(timeline, item);
      timeline.loaded = true;
      timeline.changed.bump();
    } catch {
      // Loaded again after the next connection.
    }
  }

  /** A step that came short, now whole. */
  async whole(item: Item) {
    const whole = await this.call<Item>(
      'GET',
      `threads/${item.threadId}/items/${item.id}`,
      undefined,
      30_000
    );
    const timeline = this.timelines.get(item.threadId);
    if (timeline) this.putItem(timeline, whole);
  }

  /**
   * The places in a thread where the words stand. An older service, or one
   * that does not answer: in what the app has.
   */
  async find(threadId: string, words: string): Promise<FindResult> {
    try {
      return await this.call<FindResult>(
        'GET',
        `threads/${threadId}/find?q=${encodeURIComponent(words)}`
      );
    } catch {
      const items = this.timelines.get(threadId)?.items.values() ?? [];
      return findIn([...items], words);
    }
  }

  private putItem(timeline: Timeline, item: Item) {
    const known = timeline.items.get(item.id);
    if (known && known.seq > item.seq) return;
    timeline.items.set(item.id, item);
    timeline.changed.bump();
  }

  private putThread(thread: Thread) {
    const before = this.threads.get(thread.id);
    if (before && before.seq >= thread.seq) return;
    this.threads.set(thread.id, thread);
    this.onStatus(thread, before);
    this.changed.bump();
  }

  // --- the connection

  private async connect() {
    this.retry = null;
    try {
      this.connection = (await this.renew()) ?? this.connection;
      // SSH tunnels expose no loopback URL while connecting or offline.
      if (!this.connection.url) return this.lost('offline');
      if (!this.seq) {
        const list = await this.call<{ seq: number; threads: Thread[] }>(
          'GET',
          'threads',
          undefined,
          SILENCE_MS
        );
        this.threads.clear();
        // An older service leaves out what it does not know.
        for (const thread of list.threads)
          this.threads.set(thread.id, {
            ...thread,
            schedules: thread.schedules ?? [],
          });
        this.seq = list.seq;
        for (const [id, timeline] of this.timelines)
          void this.loadItems(id, timeline);
      } // A refused WebSocket does not say why, so this asks first.
      else await this.call('GET', 'machine', undefined, SILENCE_MS);
    } catch (error) {
      const refused = (error as { status?: number }).status === 401;
      return this.lost(refused ? 'refused' : 'offline');
    }
    if (this.closed) return;
    const socket = new WebSocket(
      `${this.connection.url.replace(/^http/, 'ws')}/api/v1/events?after=${this.seq}`,
      [WS_PROTOCOL, `token.${this.connection.token}`]
    );
    this.socket = socket;
    this.listenFor(socket);
    socket.onmessage = ({ data }) => {
      this.listenFor(socket);
      this.receive(JSON.parse(data as string) as ServerEvent, socket);
    };
    socket.onclose = () => {
      if (this.socket === socket)
        this.lost(this.state === 'mismatch' ? 'mismatch' : 'offline');
    };
  }

  /** Opens an authenticated WebSocket to an interactive terminal on this machine. */
  openTerminalSocket(id: string) {
    return new WebSocket(
      `${this.connection.url.replace(/^http/, 'ws')}/api/v1/terminals/${encodeURIComponent(id)}`,
      [WS_PROTOCOL, `token.${this.connection.token}`]
    );
  }

  /** A machine that falls asleep does not close the connection. It is just silent. */
  private listenFor(socket: WebSocket) {
    if (this.silence) clearTimeout(this.silence);
    this.silence = setTimeout(() => {
      if (this.socket !== socket) return;
      this.lost('offline');
      socket.close();
    }, SILENCE_MS);
  }

  private lost(state: ClientState) {
    if (this.closed) return;
    if (this.silence) clearTimeout(this.silence);
    this.socket = null;
    if (this.state === 'online') this.since = this.lastSeen = Date.now();
    this.state = state;
    if (
      (state === 'refused' || state === 'mismatch') &&
      (this.forwardsList.length > 0 || this.hasSyncedForwards)
    ) {
      const shouldClear = this.hasSyncedForwards || !this.local;
      this.forwardSyncGen++;
      this.forwardsList = [];
      this.forwardPorts.clear();
      this.hasSyncedForwards = false;
      if (shouldClear) {
        globalThis.window?.desktop
          ?.syncForwards?.(this.connection.id, [])
          .catch(() => {});
      }
    }
    this.changed.bump();
    this.retry ??= setTimeout(() => void this.connect(), this.wait);
    this.wait = Math.min(this.wait * 2, 10_000);
  }

  /** Try now instead of after the wait. */
  reconnect() {
    if (!this.retry) return;
    clearTimeout(this.retry);
    this.wait = 500;
    void this.connect();
  }

  private receive(event: ServerEvent, socket: WebSocket) {
    switch (event.type) {
      case 'hello': {
        if (event.protocol !== PROTOCOL_VERSION) {
          this.state = 'mismatch';
          this.older = event.protocol < PROTOCOL_VERSION ? 'service' : 'app';
          return socket.close();
        }
        if (event.seq < this.seq) {
          // Another database than last time: begin again.
          this.seq = 0;
          this.timelines.clear();
          this.channelMessages.clear();
          this.projectNotes.clear();
          return socket.close();
        }
        for (const [id, timeline] of this.timelines)
          if (!timeline.loaded) void this.loadItems(id, timeline);
        this.state = 'online';
        this.older = null;
        this.wait = 500;
        this.changed.bump();
        this.deliver().catch(() => {});
        return;
      }
      case 'machine':
        this.machine = event.machine;
        // Shown while it is away, also when it was renamed.
        localStorage.setItem(
          `machine-name:${this.connection.id}`,
          event.machine.name
        );
        this.remember();
        return this.changed.bump();
      case 'forwards':
        this.forwardsList = event.forwards;
        if (
          !this.local ||
          this.forwardsList.some((f) => f.remote) ||
          this.hasSyncedForwards
        ) {
          this.syncLocalForwards();
        }
        return this.changed.bump();
      case 'elastic_state':
        this.elasticMachines.clear();
        for (const m of event.machines) this.elasticMachines.set(m.id, m);
        this.elasticInstances.clear();
        for (const inst of event.instances)
          this.elasticInstances.set(inst.id, inst);
        this.elasticChanged.bump();
        return this.changed.bump();
      case 'elastic_machine':
        if (event.removed) {
          this.elasticMachines.delete(event.machine.id);
          for (const [instId, inst] of [...this.elasticInstances]) {
            if (inst.machineId === event.machine.id)
              this.elasticInstances.delete(instId);
          }
          this.elasticBuildLogs.delete(event.machine.id);
          this.elasticBuilding.delete(event.machine.id);
          this.elasticAudit.delete(event.machine.id);
        } else {
          this.elasticMachines.set(event.machine.id, event.machine);
        }
        this.elasticChanged.bump();
        return this.changed.bump();
      case 'elastic_instance':
        if (!event.instance.id.startsWith('wake_')) {
          for (const tid of event.instance.threadIds) {
            this.elasticInstances.delete(`wake_${tid}`);
          }
        }
        this.elasticInstances.set(event.instance.id, event.instance);
        this.elasticChanged.bump();
        return this.changed.bump();
      case 'elastic_build_log': {
        const lines = this.elasticBuildLogs.get(event.machineId) ?? [];
        lines.push(event.line);
        if (lines.length > 400) lines.splice(0, lines.length - 400);
        this.elasticBuildLogs.set(event.machineId, lines);
        this.elasticBuilding.set(event.machineId, !event.done);
        return this.elasticChanged.bump();
      }
      case 'elastic_audit': {
        const list = this.elasticAudit.get(event.entry.machineId) ?? [];
        list.unshift(event.entry);
        if (list.length > 200) list.length = 200;
        this.elasticAudit.set(event.entry.machineId, list);
        return this.elasticChanged.bump();
      }
      case 'thread':
        this.seq = Math.max(this.seq, event.seq);
        if (
          event.thread.status !== 'working' &&
          this.elasticInstances.delete(`wake_${event.thread.id}`)
        ) {
          this.elasticChanged.bump();
        }
        return this.putThread(event.thread);
      case 'thread_deleted':
        this.seq = Math.max(this.seq, event.seq);
        this.threads.delete(event.id);
        this.timelines.delete(event.id);
        return this.changed.bump();
      case 'item': {
        this.seq = Math.max(this.seq, event.seq);
        const timeline = this.timelines.get(event.item.threadId);
        if (timeline) this.putItem(timeline, event.item);
        return;
      }
      case 'channel_message': {
        this.seq = Math.max(this.seq, event.seq);
        this.putChannelMessage(event.message);
        return;
      }
      case 'project_note': {
        this.seq = Math.max(this.seq, event.seq);
        this.putProjectNote(event.note);
        return;
      }
      case 'delta': {
        const timeline = this.timelines.get(event.threadId);
        const item = timeline?.items.get(event.itemId);
        if (!timeline || !item || !('text' in item.content)) return;
        const { text } = item.content;
        // A piece that is already included, or one after a gap, is left to the stored item.
        if (event.at > text.length) return;
        const added = event.text.slice(text.length - event.at);
        if (!added) return;
        timeline.items.set(item.id, {
          ...item,
          content: { ...item.content, text: text + added },
        });
        timeline.changed.bump();
      }
    }
  }

  /** Cached channel messages received from this machine (initial fetch + live WS). */
  channelMessagesOf(channelId: string): ChannelMessage[] {
    const map = this.channelMessages.get(channelId);
    return map ? [...map.values()] : [];
  }

  /** Merges a channel message into this client's local cache and notifies subscribers. */
  putChannelMessage(message: ChannelMessage) {
    let map = this.channelMessages.get(message.channelId);
    if (!map) {
      map = new Map();
      this.channelMessages.set(message.channelId, map);
    }
    const existing = map.get(message.id);
    if (!existing) {
      map.set(message.id, message);
    } else {
      const reactions = mergeReactions(existing.reactions, message.reactions);
      const seenBy = mergeSeenBy(existing.seenBy, message.seenBy);
      const threadRef = existing.threadRef ?? message.threadRef;
      const attachments = existing.attachments?.length
        ? existing.attachments
        : message.attachments;
      const latestReactionAt = reactions.reduce((m, r) => Math.max(m, r.at), 0);
      const latestSeenAt = seenBy.reduce((m, s) => Math.max(m, s.at), 0);
      const updatedAt = Math.max(
        existing.updatedAt,
        message.updatedAt,
        latestReactionAt,
        latestSeenAt
      );
      map.set(message.id, {
        ...existing,
        updatedAt,
        ...(threadRef ? { threadRef } : {}),
        ...(attachments?.length ? { attachments } : {}),
        ...(reactions.length ? { reactions } : {}),
        ...(seenBy.length ? { seenBy } : {}),
      });
    }
    this.channelChanged.bump();
  }

  /** Cached project notes received from this machine (initial fetch + live WS). */
  projectNotesOf(projectId: string): ProjectNote[] {
    const map = this.projectNotes.get(projectId);
    return map ? [...map.values()] : [];
  }

  /** Merges a project note into this client's local cache and notifies subscribers. */
  putProjectNote(note: ProjectNote) {
    let map = this.projectNotes.get(note.projectId);
    if (!map) {
      map = new Map();
      this.projectNotes.set(note.projectId, map);
    }
    const { note: merged, changed } = mergeProjectNote(
      map.get(note.id) ?? null,
      note
    );
    if (!changed) return;
    map.set(merged.id, merged);
    this.noteChanged.bump();
  }

  /** Most relevant ElasticInstance for a thread (or its Managed Machine singleton). */
  elasticInstanceOf(
    threadId: string,
    machineId?: string,
    kind?: 'scalable' | 'managed'
  ): ElasticInstance | undefined {
    const isManaged =
      kind === 'managed' ||
      (machineId
        ? this.elasticMachines.get(machineId)?.kind === 'managed' ||
          this.machine?.elasticMachines?.find((m) => m.id === machineId)
            ?.kind === 'managed'
        : false);
    if (isManaged && machineId) {
      return this.elasticInstanceForMachine(machineId);
    }
    const matching = [...this.elasticInstances.values()]
      .filter((i) => i.threadIds.includes(threadId))
      .sort((a, b) => {
        const aWake = a.id.startsWith('wake_') ? 1 : 0;
        const bWake = b.id.startsWith('wake_') ? 1 : 0;
        if (aWake !== bWake) return aWake - bWake;
        return b.lastActiveAt - a.lastActiveAt;
      });
    if (!matching.length) return undefined;
    const live = matching.find(
      (i) =>
        i.state !== 'destroyed' &&
        i.state !== 'failed' &&
        i.state !== 'sleeping'
    );
    const sleeping = matching.find((i) => i.state === 'sleeping');
    return live ?? sleeping ?? matching[0];
  }

  /** Most relevant ElasticInstance for a machine (live first, then sleeping, then latest). */
  elasticInstanceForMachine(machineId: string): ElasticInstance | undefined {
    const matching = [...this.elasticInstances.values()]
      .filter((i) => i.machineId === machineId)
      .sort((a, b) => {
        const aWake = a.id.startsWith('wake_') ? 1 : 0;
        const bWake = b.id.startsWith('wake_') ? 1 : 0;
        if (aWake !== bWake) return aWake - bWake;
        return b.lastActiveAt - a.lastActiveAt;
      });
    if (!matching.length) return undefined;
    return (
      matching.find(
        (i) =>
          i.state !== 'destroyed' &&
          i.state !== 'failed' &&
          i.state !== 'sleeping'
      ) ??
      matching.find((i) => i.state === 'sleeping') ??
      matching[0]
    );
  }

  /** Active port forwards for one thread, paired with their local loopback port. */
  forwardsOf(threadId: string): (PortForward & { localPort: number | null })[] {
    return this.forwardsList
      .filter((f) => f.threadId === threadId)
      .map((f) => ({
        ...f,
        localPort:
          this.local && !f.remote
            ? f.port
            : (this.forwardPorts.get(f.id) ?? null),
      }));
  }

  private syncLocalForwards() {
    const sync = globalThis.window?.desktop?.syncForwards;
    if (!sync) return;
    const gen = ++this.forwardSyncGen;
    const specs = (
      this.local ? this.forwardsList.filter((f) => f.remote) : this.forwardsList
    ).map((f) => ({ id: f.id, port: f.port }));
    this.hasSyncedForwards = specs.length > 0;
    void sync(this.connection.id, specs)
      .then((ports) => {
        if (this.closed || gen !== this.forwardSyncGen) return;
        this.forwardPorts = new Map(
          Object.entries(ports).map(([id, port]) => [id, port])
        );
        this.changed.bump();
      })
      .catch(() => {});
  }

  close() {
    this.closed = true;
    const shouldClear = this.hasSyncedForwards || !this.local;
    this.forwardSyncGen++;
    this.forwardsList = [];
    this.forwardPorts.clear();
    this.hasSyncedForwards = false;
    if (shouldClear) {
      globalThis.window?.desktop
        ?.syncForwards?.(this.connection.id, [])
        .catch(() => {});
    }
    if (this.silence) clearTimeout(this.silence);
    if (this.retry) clearTimeout(this.retry);
    this.socket?.close();
  }
}
