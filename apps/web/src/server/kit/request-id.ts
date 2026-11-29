import { randomUUID } from "node:crypto";

const SAFE = /^[A-Za-z0-9_-]{8,64}$/;

export function newRequestId(): string {
  return randomUUID();
}

/** Reuses a well-formed inbound `x-request-id` (proxy correlation), otherwise mints one. */
export function requestIdFrom(headers: Headers | undefined): string {
  const inbound = headers?.get("x-request-id");
  return inbound && SAFE.test(inbound) ? inbound : newRequestId();
}
