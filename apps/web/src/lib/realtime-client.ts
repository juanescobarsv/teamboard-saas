import { BoardEventSchema, type BoardEvent } from "@teamboard/shared/board";
import type { BoardState, SyncEngine } from "@teamboard/shared/board";

export type RealtimeStatus = "live" | "catching-up" | "polling" | "offline";
export type StopReason = "access_lost";

export const BACKOFF_MIN_MS = 250;
export const BACKOFF_MAX_MS = 5_000;
export const POLL_MS = 2_000;
export const SSE_RETRY_MS = 30_000;
export const POLL_AFTER_FAILURES = 3;

export interface EventSourceLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  addEventListener(type: string, listener: (ev: { data?: string }) => void): void;
  close(): void;
}

export interface RealtimeClientOptions {
  boardId: string;
  engine: SyncEngine;
  /** Loads a fresh snapshot after the server sent `reset`. */
  loadSnapshot?: () => Promise<BoardState>;
  onStatus?: (status: RealtimeStatus) => void;
  onAccessLost?: (reason: StopReason) => void;
  createEventSource?: (url: string) => EventSourceLike;
  fetchImpl?: typeof fetch;
  random?: () => number;
  /** Defaults to the global `document`; absent on the server. */
  doc?: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
}

type CatchUpResult = "ok" | "reset" | "lost" | "error";

/** Maps a persisted log row (or an already-shaped event) to a validated BoardEvent. */
export function toBoardEvent(raw: unknown): BoardEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const candidate = {
    seq: r.seq,
    type: r.type,
    payload: r.payload,
    mutationId: r.mutationId ?? null,
    actorId: r.actorId ?? "system",
    at: r.at ?? r.createdAt,
  };
  const parsed = BoardEventSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export class RealtimeClient {
  private readonly o: RealtimeClientOptions;
  private es: EventSourceLike | null = null;
  private status: RealtimeStatus = "offline";
  private failures = 0;
  private stopped = true;
  private polling = false;
  /** Names the current polling loop; a poll that returns to a newer number ends its own loop. */
  private pollLoop = 0;
  /** Snapshot loads that failed since the last one that worked. */
  private snapshotFailures = 0;
  private busy = false;
  private backoffTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly doc: RealtimeClientOptions["doc"];

  constructor(options: RealtimeClientOptions) {
    this.o = options;
    this.doc = options.doc ?? (typeof document === "undefined" ? undefined : document);
  }

  getStatus(): RealtimeStatus {
    return this.status;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.failures = 0;
    this.doc?.addEventListener("visibilitychange", this.onVisibility);
    if (this.doc?.hidden) this.setStatus("offline");
    else this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.doc?.removeEventListener("visibilitychange", this.onVisibility);
    this.teardown();
    this.setStatus("offline");
  }

  private setStatus(next: RealtimeStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.o.onStatus?.(next);
  }

  private clearTimers(): void {
    clearTimeout(this.backoffTimer);
    clearTimeout(this.pollTimer);
    clearTimeout(this.retryTimer);
    this.backoffTimer = this.pollTimer = this.retryTimer = undefined;
  }

  private closeSource(): void {
    const es = this.es;
    this.es = null;
    if (es) {
      es.onopen = es.onmessage = es.onerror = null;
      es.close();
    }
  }

  private teardown(): void {
    this.clearTimers();
    this.closeSource();
    this.polling = false;
    this.pollLoop += 1;
  }

  /** Ends the polling loop and its stream retries, also when a poll is in flight. */
  private stopPolling(): void {
    this.polling = false;
    this.pollLoop += 1;
    clearTimeout(this.pollTimer);
    clearTimeout(this.retryTimer);
    this.pollTimer = this.retryTimer = undefined;
  }

  private readonly onVisibility = (): void => {
    if (this.stopped) return;
    this.teardown();
    if (this.doc?.hidden) {
      this.setStatus("offline");
      return;
    }
    // Back in view: catch up over JSON first, then stream from the new cursor.
    this.failures = 0;
    this.setStatus("catching-up");
    void this.recover();
  };

  private url(): string {
    const id = encodeURIComponent(this.o.boardId);
    return `/api/boards/${id}/events?after=${this.o.engine.seq}`;
  }

  private connect(): void {
    if (this.stopped) return;
    this.closeSource();
    this.setStatus(this.polling ? "polling" : "catching-up");
    const make =
      this.o.createEventSource ?? ((u: string) => new EventSource(u) as unknown as EventSourceLike);
    const es = make(this.url());
    this.es = es;
    es.onopen = () => {
      if (this.es !== es) return;
      this.failures = 0;
      this.stopPolling();
      this.setStatus("live");
    };
    es.onmessage = (ev) => this.onFrame(ev.data);
    es.addEventListener("bye", () => {
      if (this.es !== es) return;
      this.closeSource();
      this.connect();
    });
    es.addEventListener("reset", () => {
      if (this.es !== es) return;
      this.closeSource();
      void this.resetFromSnapshot();
    });
    es.onerror = () => {
      if (this.es !== es) return;
      this.closeSource();
      void this.onFailure();
    };
  }

  private onFrame(data: string): void {
    let event: BoardEvent | null;
    try {
      event = toBoardEvent(JSON.parse(data));
    } catch {
      event = null;
    }
    if (!event) return;
    const engine = this.o.engine;
    if (event.seq <= engine.seq) return;
    engine.receive(event);
    if (engine.needsCatchUp) void this.recover();
  }

  /** Close the stream, catch up over JSON, then reconnect from the new cursor. */
  private async recover(): Promise<void> {
    this.closeSource();
    this.setStatus("catching-up");
    const result = await this.catchUp();
    if (this.stopped) return;
    if (result === "ok" && !this.o.engine.needsCatchUp) this.connect();
    else if (result === "reset") await this.resetFromSnapshot();
    else if (result !== "lost") await this.onFailure();
  }

  private async resetFromSnapshot(): Promise<void> {
    this.stopPolling();
    this.setStatus("catching-up");
    try {
      if (!this.o.loadSnapshot) throw new Error("no snapshot loader");
      const snapshot = await this.o.loadSnapshot();
      if (this.stopped) return;
      this.o.engine.resetTo(snapshot);
      this.snapshotFailures = 0;
      this.connect();
    } catch {
      if (this.stopped) return;
      // The stream would only answer `reset` again, so wait before asking for anything.
      this.snapshotFailures += 1;
      this.setStatus("offline");
      this.schedule(() => void this.recover(), this.snapshotFailures);
    }
  }

  /** One JSON catch-up. A 401 or 404 stops the client. */
  private async catchUp(): Promise<CatchUpResult> {
    if (this.busy) return "ok";
    this.busy = true;
    try {
      const f = this.o.fetchImpl ?? fetch;
      const res = await f(this.url(), {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      if (this.stopped) return "ok";
      if (res.status === 401 || res.status === 404) {
        this.lose();
        return "lost";
      }
      if (!res.ok) return "error";
      const page = (await res.json()) as { events?: unknown[]; reset?: boolean };
      if (this.stopped) return "ok";
      if (page.reset) return "reset";
      const events = (page.events ?? [])
        .map(toBoardEvent)
        .filter((e): e is BoardEvent => e !== null);
      this.o.engine.catchUp(events);
      return "ok";
    } catch {
      return "error";
    } finally {
      this.busy = false;
    }
  }

  private lose(): void {
    this.stopped = true;
    this.doc?.removeEventListener("visibilitychange", this.onVisibility);
    this.teardown();
    this.setStatus("offline");
    this.o.onAccessLost?.("access_lost");
  }

  private async onFailure(): Promise<void> {
    // While polling, the loop itself notices a dead session and keeps retrying the stream.
    if (this.stopped || this.polling) return;
    this.failures += 1;
    // The probe tells a dead session (401) or a removed board (404) from a flaky network.
    const probe = await this.catchUp();
    if (this.stopped) return;
    if (probe === "reset") return void (await this.resetFromSnapshot());
    if (this.failures >= POLL_AFTER_FAILURES) {
      this.startPolling();
      return;
    }
    this.setStatus("offline");
    this.schedule(() => this.connect(), this.failures);
  }

  /** Runs `next` after the backoff for `failures` failures in a row: 250 ms to 5 s, with jitter. */
  private schedule(next: () => void, failures: number): void {
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (failures - 1));
    const rand = (this.o.random ?? Math.random)();
    const delay = Math.min(BACKOFF_MAX_MS, Math.round(base * (0.5 + 0.5 * rand)));
    clearTimeout(this.backoffTimer);
    this.backoffTimer = setTimeout(next, delay);
  }

  private startPolling(): void {
    this.stopPolling();
    this.polling = true;
    const loop = this.pollLoop;
    this.setStatus("polling");
    const tick = async () => {
      this.pollTimer = undefined;
      const r = await this.catchUp();
      if (this.stopped || loop !== this.pollLoop) return;
      if (r === "reset") return void (await this.resetFromSnapshot());
      this.pollTimer = setTimeout(() => void tick(), POLL_MS);
    };
    this.pollTimer = setTimeout(() => void tick(), POLL_MS);
    const retry = () => {
      this.retryTimer = undefined;
      if (this.stopped || loop !== this.pollLoop) return;
      this.connect();
      this.retryTimer = setTimeout(retry, SSE_RETRY_MS);
    };
    this.retryTimer = setTimeout(retry, SSE_RETRY_MS);
  }
}
