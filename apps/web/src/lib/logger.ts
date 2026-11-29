import type { ErrorCode } from "@teamboard/shared/errors";

/**
 * One JSON line per endpoint invocation. The shape is closed on purpose: there is no field for
 * input, email or message text, so none can be logged by accident.
 */
export type InvocationLog = {
  requestId: string;
  endpoint: string;
  organizationId: string | null;
  userId: string | null;
  outcome: "ok" | ErrorCode;
  durationMs: number;
  /** Class name of an unexpected error (never its message or stack). */
  errorName?: string;
};

export type LogSink = (line: string) => void;

const defaultSink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

let sink: LogSink = defaultSink;

/** Test hook: capture log lines. Call with no argument to restore stdout. */
export function setLogSink(next?: LogSink): void {
  sink = next ?? defaultSink;
}

export function logInvocation(entry: InvocationLog): void {
  sink(
    JSON.stringify({
      level: entry.outcome === "unavailable" ? "error" : "info",
      msg: "endpoint",
      ts: new Date().toISOString(),
      requestId: entry.requestId,
      endpoint: entry.endpoint,
      organizationId: entry.organizationId,
      userId: entry.userId,
      outcome: entry.outcome,
      durationMs: Math.round(entry.durationMs),
      ...(entry.errorName ? { errorName: entry.errorName } : {}),
    }),
  );
}
