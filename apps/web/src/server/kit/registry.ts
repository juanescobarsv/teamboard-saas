/** Minimal shape the registry needs; the full type lives in `endpoint.ts`. */
export type RegisteredEndpoint = {
  id: string;
  kind: "action" | "query" | "route";
  access: { kind: "org" | "user" | "public" };
};

type Store = Map<string, RegisteredEndpoint>;

// Kept on globalThis so Next's separate server bundles (pages, actions, route handlers) and dev
// reloads share one registry instead of each holding a partial copy.
const KEY = Symbol.for("teamboard.endpoint-registry");
const g = globalThis as unknown as Record<symbol, Store | undefined>;
const store: Store = (g[KEY] ??= new Map());

/**
 * Registers an endpoint by ID. A duplicate ID throws, except under `next dev` where a module is
 * legitimately evaluated again on hot reload (the newer definition replaces the older one).
 */
export function register<E extends RegisteredEndpoint>(endpoint: E): E {
  if (!endpoint.id) throw new Error("endpoint id must not be empty");
  if (store.has(endpoint.id) && process.env.NODE_ENV !== "development") {
    throw new Error(`Duplicate endpoint id "${endpoint.id}"`);
  }
  store.set(endpoint.id, endpoint);
  return endpoint;
}

export function listEndpoints(): RegisteredEndpoint[] {
  return [...store.values()];
}

export function getEndpoint(id: string): RegisteredEndpoint | undefined {
  return store.get(id);
}

/** Test hook: forget every endpoint (for tests that re-evaluate modules with `vi.resetModules`). */
export function resetRegistry(): void {
  store.clear();
}
