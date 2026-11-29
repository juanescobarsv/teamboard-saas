import { PERMISSIONS } from "@teamboard/shared/permissions";

/** What the inventory needs to know of a registered endpoint (the real ones carry more). */
export type InventoryEndpoint = {
  id: string;
  kind: "action" | "query" | "route";
  access: { kind: "org" | "user" | "public"; permission?: readonly [string, string] };
  action?: unknown;
  handler?: unknown;
  method?: string;
};

export type InventoryInput = {
  endpoints: InventoryEndpoint[];
  /** Case endpoint IDs. */
  caseIds: string[];
  /** Exports of every module under `src/app/_actions`, by path relative to `src/`. */
  actionModules: Record<string, Record<string, unknown>>;
  /** Exports of every `route.{ts,tsx,js,jsx}` under `src/app`, by path relative to `src/`. */
  routeModules: Record<string, Record<string, unknown>>;
  /**
   * Source text of every ts/tsx/js/jsx/mjs file under `src/` (tests and `__suites__` excluded), by
   * path relative to `src/`.
   */
  sources: Record<string, string>;
  /** Matrix cells ("resource.action") that have no endpoint yet; see `PENDING_CELLS`. */
  pendingCells: readonly string[];
};

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
/** Next route segment config; not request handlers. */
const SEGMENT_CONFIG = new Set([
  "dynamic",
  "dynamicParams",
  "revalidate",
  "runtime",
  "maxDuration",
]);
/** Any quoted occurrence: also catches a directive placed after a leading comment. */
const USE_SERVER = /["']use server["']/;
/** The only place a server-action module may live: a `.ts` file directly under `app/_actions`. */
const ACTION_FILE = /^app\/_actions\/[^/]+\.ts$/;

export const matrixCells = (): string[] =>
  Object.entries(PERMISSIONS).flatMap(([resource, actions]) =>
    Object.keys(actions).map((action) => `${resource}.${action}`),
  );

/** Every way the endpoint registry, the files under `src/app` and the cases can disagree. */
export function inspectInventory(input: InventoryInput): string[] {
  const problems: string[] = [];
  const { endpoints } = input;

  for (const [file, exports] of Object.entries(input.actionModules)) {
    for (const [name, value] of Object.entries(exports)) {
      if (!endpoints.some((e) => e.action !== undefined && e.action === value)) {
        problems.push(`${file}: export "${name}" is not a registered endpoint's .action`);
      }
    }
  }

  const exportedHandlers = new Set<unknown>();
  for (const [file, exports] of Object.entries(input.routeModules)) {
    for (const [name, value] of Object.entries(exports)) {
      if (SEGMENT_CONFIG.has(name)) continue;
      const owner = endpoints.find((e) => e.kind === "route" && e.handler === value);
      if (!HTTP_METHODS.has(name) || !owner) {
        problems.push(`${file}: export "${name}" is not a registered endpoint's .handler`);
      } else if (owner.method !== name) {
        problems.push(`${file}: export "${name}" is the ${owner.method} handler of "${owner.id}"`);
      } else {
        exportedHandlers.add(value);
      }
    }
  }
  for (const e of endpoints) {
    if (e.kind === "route" && !exportedHandlers.has(e.handler)) {
      problems.push(`route endpoint "${e.id}" is not exported from any route.ts`);
    }
  }

  for (const [file, source] of Object.entries(input.sources)) {
    if (ACTION_FILE.test(file)) continue;
    if (file.startsWith("app/_actions/")) {
      problems.push(`${file}: only .ts files directly under src/app/_actions are allowed`);
    } else if (USE_SERVER.test(source)) {
      problems.push(`${file}: "use server" outside src/app/_actions`);
    }
  }

  const caseIds = new Set(input.caseIds);
  for (const e of endpoints) {
    if (!caseIds.has(e.id)) problems.push(`endpoint "${e.id}" has no case`);
  }
  const ids = new Set(endpoints.map((e) => e.id));
  for (const id of caseIds) if (!ids.has(id)) problems.push(`case "${id}" has no endpoint`);

  const covered = new Set(
    endpoints.flatMap((e) =>
      e.access.kind === "org" && e.access.permission ? [e.access.permission.join(".")] : [],
    ),
  );
  const pending = new Set(input.pendingCells);
  for (const cell of matrixCells()) {
    if (!covered.has(cell) && !pending.has(cell))
      problems.push(`matrix cell "${cell}" has no endpoint`);
    if (covered.has(cell) && pending.has(cell)) {
      problems.push(`matrix cell "${cell}" has an endpoint; remove it from PENDING_CELLS`);
    }
  }
  for (const cell of pending) {
    if (!matrixCells().includes(cell)) problems.push(`PENDING_CELLS lists unknown cell "${cell}"`);
  }
  return problems;
}
