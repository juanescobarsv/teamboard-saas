// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot, loadRootEnv } from "./root-env";

const KEYS = ["PRC_ROOT_ENV_A", "PRC_ROOT_ENV_B", "PRC_ROOT_ENV_C"] as const;

function workspace(files: Record<string, string>): { root: string; app: string } {
  const root = mkdtempSync(join(tmpdir(), "prc-root-env-"));
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages: []\n");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(root, name), body);
  const app = join(root, "apps", "web");
  mkdirSync(app, { recursive: true });
  return { root, app };
}

afterEach(() => {
  for (const k of KEYS) delete process.env[k];
});

describe("loadRootEnv", () => {
  it("finds the workspace root from a nested app directory", () => {
    const { root, app } = workspace({});
    expect(findRepoRoot(app)).toBe(root);
  });

  it("returns null outside a workspace", () => {
    expect(findRepoRoot(mkdtempSync(join(tmpdir(), "prc-no-ws-")))).toBeNull();
  });

  it("loads the root .env when started from apps/web", () => {
    const { app } = workspace({ ".env": "PRC_ROOT_ENV_A=from-root\n" });
    const loaded = loadRootEnv(app);
    expect(loaded).toHaveLength(1);
    expect(process.env.PRC_ROOT_ENV_A).toBe("from-root");
  });

  it("prefers .env.local over .env and never overrides the existing environment", () => {
    process.env.PRC_ROOT_ENV_C = "from-shell";
    const { app } = workspace({
      ".env": "PRC_ROOT_ENV_A=env\nPRC_ROOT_ENV_B=env\nPRC_ROOT_ENV_C=env\n",
      ".env.local": "PRC_ROOT_ENV_A=local\n",
    });
    expect(loadRootEnv(app)).toHaveLength(2);
    expect(process.env.PRC_ROOT_ENV_A).toBe("local");
    expect(process.env.PRC_ROOT_ENV_B).toBe("env");
    expect(process.env.PRC_ROOT_ENV_C).toBe("from-shell");
  });

  it("does nothing when no env file exists", () => {
    const { app } = workspace({});
    expect(loadRootEnv(app)).toEqual([]);
    expect(process.env.PRC_ROOT_ENV_A).toBeUndefined();
  });
});
