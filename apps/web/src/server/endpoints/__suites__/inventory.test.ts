import { describe, expect, it } from "vitest";
import { listEndpoints } from "@/server/kit/registry";
import { loadCases } from "./cases";
import {
  inspectInventory,
  matrixCells,
  type InventoryEndpoint,
  type InventoryInput,
} from "./inventory";
import { PENDING_CELLS } from "./pending-cells";

type Mods = Record<string, Record<string, unknown>>;

// Importing every endpoint, action and route module registers all endpoints.
import.meta.glob(["../*.ts", "!../*.test.ts"], { eager: true });
const relToSrc = (file: string) => file.replace(/^\/src\//, "");
const keyed = (mods: Mods): Mods =>
  Object.fromEntries(Object.entries(mods).map(([file, m]) => [relToSrc(file), m]));
const actionModules = keyed(import.meta.glob("/src/app/_actions/*.ts", { eager: true }) as Mods);
const routeModules = keyed(
  import.meta.glob("/src/app/**/route.{ts,tsx,js,jsx}", { eager: true }) as Mods,
);
// Every source file, so a "use server" module anywhere (components, lib, server, nested or
// non-.ts files under _actions, .js files) is seen.
const rawSources = import.meta.glob(
  [
    "/src/**/*.{ts,tsx,js,jsx,mjs}",
    "!/src/**/*.test.*",
    "!/src/**/__suites__/**", // inventory.ts quotes the directive in its own messages
  ],
  {
    eager: true,
    query: "?raw",
    import: "default",
  },
) as Record<string, string>;
const sources = Object.fromEntries(
  Object.entries(rawSources).map(([file, source]) => [relToSrc(file), source]),
);

describe("inventory of the real application", () => {
  it("has no problems", () => {
    const problems = inspectInventory({
      endpoints: listEndpoints() as unknown as InventoryEndpoint[],
      caseIds: [...loadCases().keys()],
      actionModules,
      routeModules,
      sources,
      pendingCells: PENDING_CELLS,
    });
    expect(problems).toEqual([]);
  });

  it("sees the files it is meant to police", () => {
    expect(Object.keys(actionModules).length).toBeGreaterThan(0);
    expect(Object.keys(routeModules).length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(sources)).toContain("app/_actions/org.ts");
    expect(Object.keys(sources)).toContain("server/kit/endpoint.ts");
    expect(Object.keys(sources).some((f) => f.startsWith("components/"))).toBe(true);
    expect(Object.keys(sources).some((f) => /\.test\.|__suites__/.test(f))).toBe(false);
  });
});

/** Each failure mode, proven against a fake registry. */
describe("inventory failure modes", () => {
  const action = () => undefined;
  const handler = () => undefined;
  const orgEp: InventoryEndpoint = {
    id: "x.do",
    kind: "action",
    access: { kind: "org", permission: ["board", "create"] },
    action,
  };
  const routeEp: InventoryEndpoint = {
    id: "x.route",
    kind: "route",
    method: "GET",
    access: { kind: "public" },
    handler,
  };
  const base = (over: Partial<InventoryInput> = {}): InventoryInput => ({
    endpoints: [orgEp, routeEp],
    caseIds: ["x.do", "x.route"],
    actionModules: { "app/_actions/x.ts": { do: action } },
    routeModules: { "app/api/x/route.ts": { GET: handler, dynamic: "force-dynamic" } },
    sources: {
      "app/_actions/x.ts": '"use server";\n',
      "app/page.tsx": "export default null;",
      "lib/y.ts": "export const y = 1;",
    },
    pendingCells: matrixCells().filter((c) => c !== "board.create"),
    ...over,
  });

  it("passes when everything lines up", () => {
    expect(inspectInventory(base())).toEqual([]);
  });

  it("fails for an _actions export that is not an endpoint's action", () => {
    const problems = inspectInventory(
      base({ actionModules: { "app/_actions/x.ts": { do: action, sneaky: () => 1 } } }),
    );
    expect(problems).toEqual([
      'app/_actions/x.ts: export "sneaky" is not a registered endpoint\'s .action',
    ]);
  });

  it("fails for a route export that is not an endpoint's handler, and for a wrong verb", () => {
    expect(
      inspectInventory(
        base({ routeModules: { "app/api/x/route.ts": { GET: handler, POST: () => 1 } } }),
      ),
    ).toEqual(['app/api/x/route.ts: export "POST" is not a registered endpoint\'s .handler']);
    expect(
      inspectInventory(base({ routeModules: { "app/api/x/route.ts": { POST: handler } } })),
    ).toEqual([
      'app/api/x/route.ts: export "POST" is the GET handler of "x.route"',
      'route endpoint "x.route" is not exported from any route.ts',
    ]);
    expect(
      inspectInventory(
        base({ routeModules: { "app/api/x/route.ts": { GET: handler, helper: handler } } }),
      ),
    ).toEqual(['app/api/x/route.ts: export "helper" is not a registered endpoint\'s .handler']);
  });

  it('fails for "use server" in any file outside the checked action modules', () => {
    const directive = '"use server";\nexport const a = 1';
    const outside = [
      "app/(app)/page.tsx",
      "components/x.ts",
      "server/x.ts",
      "lib/x.ts",
      "lib/x.js",
      "lib/x.jsx",
      "lib/x.mjs",
      "app/api/x/route.tsx",
      "app/api/x/route.js",
    ];
    for (const file of outside) {
      expect(inspectInventory(base({ sources: { [file]: directive } })), file).toEqual([
        `${file}: "use server" outside src/app/_actions`,
      ]);
    }
  });

  it("catches the directive in either quote style, inline, and after a leading comment", () => {
    for (const source of [
      "export async function f() {\n  'use server';\n}",
      '/* c */"use server";\nexport const a = 1',
      '// c\n"use server";\nexport const a = 1',
      '/**\n * doc\n */\n\n"use server"',
    ]) {
      expect(inspectInventory(base({ sources: { "server/x.ts": source } }))).toEqual([
        'server/x.ts: "use server" outside src/app/_actions',
      ]);
    }
  });

  it("fails for any file under _actions that is not a .ts directly in it", () => {
    for (const file of [
      "app/_actions/sub/x.ts",
      "app/_actions/x.tsx",
      "app/_actions/x.js",
      "app/_actions/helper.mjs",
    ]) {
      for (const source of ['"use server";\n', "export const a = 1;"]) {
        expect(inspectInventory(base({ sources: { [file]: source } })), file).toEqual([
          `${file}: only .ts files directly under src/app/_actions are allowed`,
        ]);
      }
    }
  });

  it("fails for an endpoint without a case, and for a case without an endpoint", () => {
    expect(inspectInventory(base({ caseIds: ["x.route"] }))).toEqual([
      'endpoint "x.do" has no case',
    ]);
    expect(inspectInventory(base({ caseIds: ["x.do", "x.route", "y.gone"] }))).toEqual([
      'case "y.gone" has no endpoint',
    ]);
  });

  it("fails for a matrix cell without an endpoint, and for a stale pending entry", () => {
    expect(inspectInventory(base({ pendingCells: matrixCells() }))).toEqual([
      'matrix cell "board.create" has an endpoint; remove it from PENDING_CELLS',
    ]);
    expect(
      inspectInventory(
        base({ pendingCells: base().pendingCells.filter((c) => c !== "audit.read") }),
      ),
    ).toEqual(['matrix cell "audit.read" has no endpoint']);
    expect(
      inspectInventory(base({ pendingCells: [...base().pendingCells, "nope.nothing"] })),
    ).toEqual(['PENDING_CELLS lists unknown cell "nope.nothing"']);
  });
});
