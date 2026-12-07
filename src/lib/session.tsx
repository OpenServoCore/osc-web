import {
  defaultResponseDeadlineUs,
  unpackVersion,
  type AdapterInfo,
  type BaudRate,
  type Descriptor,
  type Found,
  type OscClient,
  type Ping,
  type Rails,
} from "@openservocore/client";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { isAdapter, openClient, simRequested } from "./backend";
import { BusContext, type BusHost } from "./bus/hooks";
import { BusManager, systemClock, type Snapshot } from "./bus/manager";
import {
  CONSTANT_REGISTERS,
  constantsFrom,
  faultText,
  healthFrom,
  HEALTH_REGISTERS,
  liveFrom,
  LIVE_REGISTERS,
  STORE_REGISTERS,
  storeStateFrom,
  type CardValues,
  type Layout,
} from "./bus/spans";
import { DISCONNECTED, isDisconnect } from "./bus/stats";
import { animationFrame, BusStore } from "./bus/store";
import { fetchDescriptor } from "./descriptor";
import { isLayoutRefusal, updateOffer } from "./firmware-update";
import {
  idle,
  reduce,
  type Servo,
  type SessionEvent,
  type SessionState,
  type Status,
} from "./session-state";

export type { Servo, Status } from "./session-state";

export interface Session {
  status: Status;
  error: string | undefined;
  baud: BaudRate | undefined;
  rails: Rails | undefined;
  /** The open adapter's INFO; undefined means no client. */
  adapterInfo: AdapterInfo | undefined;
  simulated: boolean;
  servos: Servo[];
  selected: number | undefined;
  /** Ids the last speed change lost, per its reunion roster. */
  missing: number[];
  /** The selected servo's descriptor. */
  descriptor: Descriptor | undefined;
  descriptorError: string | undefined;
  descriptorFor: (servo: Servo) => Descriptor | undefined;
  /** Whether the servo runs firmware of another table layout: only the update reaches it. */
  outdated: (servo: Servo) => boolean;
  /** Per uid, the values the cards subscribe to about once a second. */
  values: ReadonlyMap<string, CardValues>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  discover: () => Promise<void>;
  setRails: (patch: Partial<Rails>) => Promise<void>;
  setBaud: (rate: BaudRate) => Promise<void>;
  select: (id: number | undefined) => void;
  /** Re-reads a servo's CALIB constants, after a calibration write. */
  refreshConstants: (uid: string) => void;
}

const SessionContext = createContext<Session | undefined>(undefined);

/** One descriptor, shared by every servo of that model and firmware. */
interface Model {
  descriptor: Descriptor;
  layout: Layout;
}

interface Snap {
  state: SessionState;
  client: OscClient | undefined;
  adapterInfo: AdapterInfo | undefined;
  simulated: boolean;
  models: ReadonlyMap<string, Model>;
  layoutErrors: ReadonlyMap<string, string>;
  values: ReadonlyMap<string, CardValues>;
}

const initial: Snap = {
  state: idle,
  client: undefined,
  adapterInfo: undefined,
  simulated: false,
  models: new Map(),
  layoutErrors: new Map(),
  values: new Map(),
};

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Descriptors are published per model and major.minor. */
function modelKey(ping: Ping): string {
  const [major, minor] = unpackVersion(ping.fw);
  return `${ping.model}/${major}.${minor}`;
}

function busLayout(descriptor: Descriptor): Layout {
  return {
    encode: descriptor.encode.bind(descriptor),
    decode: descriptor.decode.bind(descriptor),
    fields: descriptor.fields(),
  };
}

// The adapter takes one command at a time, so the pings run in sequence.
async function pingAll(client: OscClient, found: Found[]): Promise<Servo[]> {
  const count = new Map<number, number>();
  for (const f of found) count.set(f.id, (count.get(f.id) ?? 0) + 1);
  const servos: Servo[] = [];
  for (const f of found) {
    servos.push({ ...f, ping: count.get(f.id) === 1 ? await client.ping(f.id) : undefined });
  }
  return servos;
}

/**
 * Brings every servo of this app's table layout to the default deadline;
 * resolves to the ids the client refused for another layout. The client
 * checks every id before it writes any, so a refusal sends nothing.
 */
async function syncDeadlines(client: OscClient, ids: number[]): Promise<number[]> {
  const us = defaultResponseDeadlineUs();
  try {
    await client.syncResponseDeadline(ids, us);
    return [];
  } catch (e) {
    if (!isLayoutRefusal(e)) throw e;
  }
  const refused: number[] = [];
  for (const id of ids) {
    try {
      await client.syncResponseDeadline([id], us);
    } catch (e) {
      if (!isLayoutRefusal(e)) throw e;
      refused.push(id);
    }
  }
  return refused;
}

async function release(client: OscClient): Promise<void> {
  try {
    await client.close();
  } finally {
    client.free();
  }
}

/** Owns the wasm client through the bus manager; `reduce` owns every state change. */
class Controller {
  private snap = initial;
  private readonly bus = new BusManager(systemClock);
  readonly host: BusHost = { manager: this.bus, store: new BusStore(animationFrame) };
  private readonly cards = new Map<string, Partial<CardValues>>();
  private readonly subscriptions = new Map<string, () => void>();
  private readonly reading = new Set<string>();
  private readonly fetching = new Map<string, Promise<void>>();
  /** Model keys of another table layout: no descriptor, no table read, only the update. */
  private readonly outdated = new Set<string>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = (): Snap => this.snap;

  private set(patch: Partial<Snap>): void {
    this.snap = { ...this.snap, ...patch };
    for (const listener of this.listeners) listener();
  }

  private dispatch(event: SessionEvent): void {
    this.set({ state: reduce(this.snap.state, event) });
  }

  refreshConstants(uid: string): void {
    const servo = this.snap.state.servos.find((s) => s.uid === uid);
    if (servo === undefined) return;
    const card = this.cards.get(uid);
    if (card !== undefined) card.constants = undefined;
    this.readConstants(servo);
  }

  modelFor(servo: Servo): Model | undefined {
    return servo.ping === undefined ? undefined : this.snap.models.get(modelKey(servo.ping));
  }

  isOutdated(servo: Servo): boolean {
    return servo.ping !== undefined && this.outdated.has(modelKey(servo.ping));
  }

  layoutErrorFor(servo: Servo): string | undefined {
    return servo.ping === undefined ? undefined : this.snap.layoutErrors.get(modelKey(servo.ping));
  }

  private readonly layoutById = (id: number): Layout | undefined => {
    const servo = this.snap.state.servos.find((s) => s.id === id);
    return servo === undefined ? undefined : this.modelFor(servo)?.layout;
  };

  private loadModels(servos: Servo[]): void {
    for (const servo of servos) {
      const { ping } = servo;
      if (ping === undefined) continue;
      const key = modelKey(ping);
      if (this.snap.models.has(key) || this.fetching.has(key) || this.outdated.has(key)) continue;
      const fetched = fetchDescriptor(ping.model, ping.fw)
        .then(
          (descriptor) => {
            if (this.snap.models.has(key)) {
              descriptor.free();
              return;
            }
            const models = new Map(this.snap.models);
            models.set(key, { descriptor, layout: busLayout(descriptor) });
            const layoutErrors = new Map(this.snap.layoutErrors);
            layoutErrors.delete(key);
            this.set({ models, layoutErrors });
            for (const s of this.snap.state.servos) {
              if (s.ping !== undefined && modelKey(s.ping) === key) this.bus.layoutChanged(s.id);
            }
            this.syncCards();
          },
          (e: unknown) => {
            const layoutErrors = new Map(this.snap.layoutErrors);
            layoutErrors.set(key, message(e));
            this.set({ layoutErrors });
          },
        )
        .finally(() => {
          this.fetching.delete(key);
        });
      this.fetching.set(key, fetched);
    }
  }

  private refuse(servos: Servo[]): void {
    const layoutErrors = new Map(this.snap.layoutErrors);
    for (const { ping } of servos) {
      if (ping === undefined) continue;
      const key = modelKey(ping);
      this.outdated.add(key);
      layoutErrors.set(key, updateOffer(unpackVersion(ping.fw)));
    }
    if (servos.length > 0) this.set({ layoutErrors });
  }

  async connect(): Promise<void> {
    const { status } = this.snap.state;
    if (status !== "disconnected" && status !== "error" && status !== "lost") return;
    this.dispatch({ type: "connect" });
    let client: OscClient;
    try {
      client = await openClient();
    } catch (e) {
      this.dispatch({ type: "fail", error: message(e) });
      return;
    }
    this.set({ client, adapterInfo: client.adapterInfo(), simulated: simRequested() });
    this.bus.attach(client, this.layoutById, this.lost);
    await this.scan(client);
  }

  /** With `rate`, migrates the fleet first (servos, then the host, then the reunion sweep). */
  private async scan(client: OscClient, rate?: BaudRate): Promise<void> {
    this.dispatch({ type: "scan" });
    this.clearCards();
    // The whole scan is one exclusive turn: the lanes stay frozen, so on a
    // failure the client is released with nothing else reaching for it.
    const failure = await this.bus
      .exclusive(async (): Promise<unknown> => {
        try {
          if (rate !== undefined) {
            const ids = [...new Set(this.snap.state.servos.map((s) => s.id))];
            const roster = await client.setBaud(ids, rate);
            this.dispatch({ type: "migrated", roster });
          }
          const baud = await client.findBusBaud();
          const servos = await pingAll(client, await client.discover());
          // An id more than one node answers would collide on the deadline read.
          const unique = servos.filter((s) => s.ping !== undefined).map((s) => s.id);
          const refused = await syncDeadlines(client, unique);
          const rails = await client.rails();
          if (this.snap.client !== client) return undefined;
          this.refuse(servos.filter((s) => refused.includes(s.id)));
          this.dispatch({ type: "found", servos, baud, rails });
          this.bus.roster([...new Set(servos.map((s) => s.id))]);
          this.loadModels(servos);
          return undefined;
        } catch (e) {
          this.bus.detach(message(e));
          return e;
        }
      })
      .catch((e: unknown) => e);
    if (failure === undefined) {
      this.syncCards();
      return;
    }
    if (this.snap.client !== client) return;
    this.set({ client: undefined, adapterInfo: undefined, simulated: false });
    this.clearCards();
    this.dispatch(
      isDisconnect(failure)
        ? { type: "lost", error: message(failure) }
        : { type: "fail", error: message(failure) },
    );
    await release(client);
  }

  // The fleet cards: one slow subscription per servo over the live sensors and
  // the health block, plus the CALIB constants read once.
  private syncCards(): void {
    const wanted = new Set<string>();
    if (this.snap.state.status === "ready") {
      for (const servo of this.snap.state.servos) {
        if (this.modelFor(servo) === undefined) continue;
        wanted.add(servo.uid);
        if (this.subscriptions.has(servo.uid)) continue;
        this.cards.set(servo.uid, {});
        this.subscriptions.set(
          servo.uid,
          this.bus.subscribe(
            {
              id: servo.id,
              registers: [...LIVE_REGISTERS, ...HEALTH_REGISTERS, ...STORE_REGISTERS],
              rate: "slow",
            },
            (snapshot) => {
              this.onCard(servo.uid, snapshot);
            },
          ),
        );
        this.readConstants(servo);
      }
    }
    for (const [uid, stop] of this.subscriptions) {
      if (wanted.has(uid)) continue;
      stop();
      this.subscriptions.delete(uid);
      this.cards.delete(uid);
    }
    this.publishCards();
  }

  private clearCards(): void {
    for (const stop of this.subscriptions.values()) stop();
    this.subscriptions.clear();
    this.cards.clear();
    this.set({ values: new Map() });
  }

  private readConstants(servo: Servo): void {
    if (this.reading.has(servo.uid)) return;
    this.reading.add(servo.uid);
    void this.bus
      .readOnce(servo.id, CONSTANT_REGISTERS)
      .then(
        (snapshot) => {
          const card = this.cards.get(servo.uid);
          if (card === undefined) return;
          card.constants = constantsFrom(snapshot.read);
          this.publishCards();
        },
        () => undefined,
      )
      .finally(() => this.reading.delete(servo.uid));
  }

  private onCard(uid: string, snapshot: Snapshot): void {
    const card = this.cards.get(uid);
    if (card === undefined) return;
    if (snapshot.stale) {
      card.live = undefined;
      card.health = undefined;
      card.store = undefined;
    } else {
      card.live = liveFrom(snapshot.read);
      card.health = healthFrom(snapshot.read);
      card.store = storeStateFrom(snapshot.read);
      // A constants read that failed, or one a calibration write invalidated,
      // is retried on the next card snapshot.
      if (card.constants === undefined) {
        const servo = this.snap.state.servos.find((s) => s.uid === uid);
        if (servo !== undefined) this.readConstants(servo);
      }
    }
    this.publishCards();
  }

  private publishCards(): void {
    const values = new Map<string, CardValues>();
    for (const [uid, card] of this.cards) {
      const { constants, live, health, store } = card;
      if (constants === undefined || live === undefined || health === undefined) continue;
      if (store === undefined) continue;
      values.set(uid, { constants, live, health, store });
    }
    this.set({ values });
  }

  async discover(): Promise<void> {
    const { client } = this.snap;
    if (client === undefined || this.snap.state.status !== "ready") return;
    await this.scan(client);
  }

  async setBaud(rate: BaudRate): Promise<void> {
    const { client } = this.snap;
    if (client === undefined || this.snap.state.status !== "ready") return;
    await this.scan(client, rate);
  }

  async setRails(patch: Partial<Rails>): Promise<void> {
    const { client } = this.snap;
    if (client === undefined || this.snap.state.status !== "ready") return;
    // Each toggle merges over the state the previous one acked.
    const rails = await this.bus.command((c) => {
      const cur = this.snap.state.rails ?? { v3v3: false, v5: false };
      return c.setRails(patch.v3v3 ?? cur.v3v3, patch.v5 ?? cur.v5);
    });
    if (this.snap.client === client) this.dispatch({ type: "rails", rails });
  }

  /** The adapter is gone: stop the lanes, drop the client, keep the reason. */
  private readonly lost = (error: string): void => {
    const { client } = this.snap;
    if (client === undefined) return;
    this.set({ client: undefined, adapterInfo: undefined, simulated: false });
    this.clearCards();
    // Safe from inside the manager's own dispatch: the call in flight has
    // already rejected and nothing new is picked while the client is unset.
    this.bus.detach(error);
    this.dispatch({ type: "lost", error });
    // The device is already gone, so closing it is best effort.
    release(client).catch(() => undefined);
  };

  /** The browser says a device left; only the open adapter ends this session. */
  deviceGone(device: { vendorId: number; productId: number }): void {
    if (this.snap.client === undefined || this.snap.simulated) return;
    if (!isAdapter(device)) return;
    this.lost(DISCONNECTED);
  }

  /** Test hook: a table into a simulated servo, the way osc-ident puts one there. */
  async writePosLut(id: number, points: number[]): Promise<void> {
    const servo = this.snap.state.servos.find((s) => s.id === id);
    // The servo answers before its descriptor arrives; the write needs the descriptor.
    if (servo?.ping !== undefined) await this.fetching.get(modelKey(servo.ping));
    const descriptor = servo === undefined ? undefined : this.modelFor(servo)?.descriptor;
    if (descriptor === undefined) throw new Error(`no descriptor for ID ${id}`);
    return this.bus.command((c) => c.writePosLut(id, descriptor, points));
  }

  /** Test hook: the simulated adapter fails with the text a real unplug produces. */
  sever(): void {
    this.lost(
      `pipe: NotFoundError: Failed to execute 'transferOut' on 'USBDevice': ${DISCONNECTED}`,
    );
  }

  async disconnect(): Promise<void> {
    const { client } = this.snap;
    if (client === undefined) return;
    this.set({ client: undefined, adapterInfo: undefined, simulated: false });
    this.clearCards();
    this.dispatch({ type: "disconnect" });
    // Detaching from inside an exclusive turn: the exchange in flight has
    // settled and the lanes are frozen, so the client is free to release.
    await this.bus
      .exclusive(() => {
        this.bus.detach("disconnected");
        return Promise.resolve();
      })
      .catch(() => undefined);
    await release(client);
  }

  select(id: number | undefined): void {
    if (this.snap.state.status !== "ready") return;
    this.dispatch({ type: "select", id });
    const servo = this.snap.state.servos.find((s) => s.id === id);
    if (servo !== undefined) this.loadModels([servo]);
  }
}

function withHealth(servo: Servo, values: CardValues | undefined): Servo {
  if (values === undefined) return servo;
  return {
    ...servo,
    fault: faultText(values.health.faultFlags),
    unsaved: values.health.unsaved,
    calibrated: values.constants.calibrated.valid,
  };
}

/** `?sim` only: the handle a browser spec drives the fake adapter through. */
interface SimWindow extends Window {
  __osc?: { sever: () => void; writePosLut: (id: number, points: number[]) => Promise<void> };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ctl] = useState(() => new Controller());
  const snap = useSyncExternalStore(ctl.subscribe, ctl.snapshot, ctl.snapshot);
  const navigate = useNavigate();

  useEffect(() => {
    if (simRequested()) void ctl.connect();
  }, [ctl]);

  // An unplug on an idle bus has no exchange to reject, so the browser's own
  // event is what ends the session; the sim is severed by a test instead.
  useEffect(() => {
    if (simRequested()) {
      const w = window as SimWindow;
      w.__osc = {
        sever: () => {
          ctl.sever();
        },
        writePosLut: (id, points) => ctl.writePosLut(id, points),
      };
      return () => {
        delete w.__osc;
      };
    }
    const usb = (navigator as { usb?: USB }).usb;
    if (usb === undefined) return;
    const gone = (e: USBConnectionEvent) => {
      ctl.deviceGone(e.device);
    };
    usb.addEventListener("disconnect", gone);
    return () => {
      usb.removeEventListener("disconnect", gone);
    };
  }, [ctl]);

  const selected = snap.state.servos.find((s) => s.id === snap.state.selected);
  const value: Session = {
    status: snap.state.status,
    error: snap.state.error,
    baud: snap.state.baud,
    rails: snap.state.rails,
    adapterInfo: snap.adapterInfo,
    simulated: snap.simulated,
    servos: snap.state.servos.map((s) => withHealth(s, snap.values.get(s.uid))),
    selected: snap.state.selected,
    missing: snap.state.missing,
    descriptor: selected === undefined ? undefined : ctl.modelFor(selected)?.descriptor,
    descriptorError: selected === undefined ? undefined : ctl.layoutErrorFor(selected),
    descriptorFor: (servo) => ctl.modelFor(servo)?.descriptor,
    outdated: (servo) => ctl.isOutdated(servo),
    values: snap.values,
    connect: () => ctl.connect(),
    disconnect: async () => {
      await Promise.all([ctl.disconnect(), navigate({ to: "/", search: true })]);
    },
    discover: () => ctl.discover(),
    setRails: (patch) => ctl.setRails(patch),
    setBaud: (rate) => ctl.setBaud(rate),
    select: (id) => {
      ctl.select(id);
    },
    refreshConstants: (uid) => {
      ctl.refreshConstants(uid);
    },
  };
  return (
    <BusContext.Provider value={ctl.host}>
      <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
    </BusContext.Provider>
  );
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (s === undefined) throw new Error("useSession outside SessionProvider");
  return s;
}
