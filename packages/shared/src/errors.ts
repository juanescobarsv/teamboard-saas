export const ERROR_CODES = [
  "unauthenticated",
  "not_found",
  "forbidden",
  "invalid_input",
  "stale",
  "conflict",
  "limit_reached",
  "rate_limited",
  "replay_miss",
  "unavailable",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status per error code (architecture section 6). */
export const HTTP_STATUS = {
  unauthenticated: 401,
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  stale: 409,
  conflict: 409,
  limit_reached: 403,
  rate_limited: 429,
  replay_miss: 404,
  unavailable: 503,
} as const satisfies Record<ErrorCode, number>;

export type Result<T> =
  { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };

/** Typed failure; throwing one inside an endpoint handler yields the matching result code. */
export class AppError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message?: string) {
    super(message ?? code);
    this.name = "AppError";
    this.code = code;
  }
}

export class Unauthenticated extends AppError {
  constructor(message?: string) {
    super("unauthenticated", message);
  }
}
export class NotFound extends AppError {
  constructor(message?: string) {
    super("not_found", message);
  }
}
export class Forbidden extends AppError {
  constructor(message?: string) {
    super("forbidden", message);
  }
}
export class InvalidInput extends AppError {
  constructor(message?: string) {
    super("invalid_input", message);
  }
}
export class Stale extends AppError {
  constructor(message?: string) {
    super("stale", message);
  }
}
export class Conflict extends AppError {
  constructor(message?: string) {
    super("conflict", message);
  }
}
export class LimitReached extends AppError {
  constructor(message?: string) {
    super("limit_reached", message);
  }
}
export class RateLimited extends AppError {
  constructor(message?: string) {
    super("rate_limited", message);
  }
}
export class ReplayMiss extends AppError {
  constructor(message?: string) {
    super("replay_miss", message);
  }
}
export class Unavailable extends AppError {
  constructor(message?: string) {
    super("unavailable", message);
  }
}

export const ok = <T>(data: T): Result<T> => ({ ok: true, data });
export const fail = (code: ErrorCode, message: string = code): Result<never> => ({
  ok: false,
  error: { code, message },
});
