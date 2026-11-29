import { ZodError } from "zod";
import { AppError, HTTP_STATUS, fail, type ErrorCode, type Result } from "@teamboard/shared/errors";

export * from "@teamboard/shared/errors";

export type ErrorOutcome = { result: Result<never>; code: ErrorCode; errorName?: string };

/** Zod issues as `path: message`; never echoes the offending value. */
export function describeZodError(error: ZodError): string {
  return error.issues
    .map((i) => `${i.path.length ? i.path.join(".") : "input"}: ${i.message}`)
    .join("; ");
}

/**
 * Typed errors map to their code. Anything else is `unavailable` carrying only the request ID:
 * no message, no stack. The invocation log records only the error class name (`errorName`), since
 * messages can contain user input.
 */
export function toErrorOutcome(err: unknown, requestId: string): ErrorOutcome {
  if (err instanceof AppError) {
    return { result: fail(err.code, err.message), code: err.code };
  }
  const errorName = err instanceof Error ? err.constructor.name : typeof err;
  return {
    result: fail("unavailable", `Something went wrong. Request ID: ${requestId}`),
    code: "unavailable",
    errorName,
  };
}

export function statusOf(code: ErrorCode): number {
  return HTTP_STATUS[code];
}
