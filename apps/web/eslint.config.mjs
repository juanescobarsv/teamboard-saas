import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/**
 * Import boundaries (architecture section 5). `no-restricted-imports` options replace each other
 * when several config objects match a file, so each region below lists the complete set of
 * restrictions that apply to it (later entries win). Tests and `src/test` are exempt: they build
 * worlds with the owner role and import schema files directly.
 */
const m = {
  pages:
    "Pages and components call endpoints only (src/server/endpoints); never the database or repositories.",
  authSchema: "Auth tables are read and written only through src/server/auth (or src/db/seed).",
  systemSchema:
    "System tables are importable only from server/billing, server/ai/budget.ts and server/kit/rate-limit.ts.",
  barrel:
    "Import tenant tables from @/db/schema/tenant; the @/db/schema barrel also exports auth and system tables.",
  system:
    "systemOrgContext is limited to server/billing/processor.ts, server/endpoints/{org,members}.ts and src/db/seed.",
  orgs: "server/auth/organizations.ts takes raw IDs; only server/endpoints/{org,members}.ts and server/auth/** may import it.",
  mint: "unsafeMintOrgContext is for server/kit/system-context.ts only; use resolveOrgContext.",
};

const pages = {
  group: [
    "@/db",
    "@/db/*",
    "@/db/**",
    "**/db",
    "**/db/**",
    "@/server/repo",
    "@/server/repo/**",
    "**/server/repo",
    "**/server/repo/**",
    "@/server/kit/system-context",
    "**/system-context",
  ],
  message: m.pages,
};
/** The barrel re-exports the auth and system tables; runtime code imports `@/db/schema/tenant`. */
const barrel = {
  // `regex`, not `group`: a gitignore-style "@/db/schema" would also match "@/db/schema/tenant".
  regex: "(^|/)db/schema(/index)?$",
  message: m.barrel,
};
const authSchema = {
  group: ["@/db/schema/auth", "**/db/schema/auth", "**/schema/auth"],
  message: m.authSchema,
};
const systemSchema = {
  group: ["@/db/schema/system", "**/db/schema/system", "**/schema/system"],
  message: m.systemSchema,
};
const system = {
  // `**/system-context` also catches the sibling import `./system-context` from server/kit.
  group: ["@/server/kit/system-context", "**/system-context"],
  importNames: ["systemOrgContext"],
  message: m.system,
};
const mint = {
  group: ["@/server/auth/org-context", "**/auth/org-context", "**/org-context"],
  importNames: ["unsafeMintOrgContext"],
  message: m.mint,
};

const orgs = {
  group: ["@/server/auth/organizations", "**/auth/organizations"],
  message: m.orgs,
};

const restrict = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns }],
});

/** Runtime code reads only DATABASE_URL_APP; the owner URL belongs to scripts and migrate.ts. */
const ownerUrlMessage =
  "Runtime code must not read DATABASE_URL (owner role); use DATABASE_URL_APP. Only scripts/** and src/db/migrate.ts may.";
const ownerUrl = {
  "no-restricted-syntax": [
    "error",
    // process.env.DATABASE_URL, getEnv().DATABASE_URL
    { selector: "MemberExpression[property.name='DATABASE_URL']", message: ownerUrlMessage },
    // process.env["DATABASE_URL"]
    { selector: "MemberExpression[property.value='DATABASE_URL']", message: ownerUrlMessage },
    // const { DATABASE_URL } = process.env
    { selector: "ObjectPattern > Property[key.name='DATABASE_URL']", message: ownerUrlMessage },
  ],
};

const src = ["src/**/*.{ts,tsx,mts}"];

const boundaries = [
  {
    files: src,
    rules: { ...restrict(authSchema, systemSchema, system, mint, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/app/**", "src/components/**"],
    rules: {
      ...restrict(pages, authSchema, systemSchema, system, mint, orgs, barrel),
      ...ownerUrl,
    },
  },
  {
    files: ["src/server/auth/**"],
    rules: { ...restrict(systemSchema, system, mint, barrel), ...ownerUrl },
  },
  { files: ["src/db/**"], rules: { ...restrict(authSchema, system, mint, orgs), ...ownerUrl } },
  { files: ["src/db/seed/**"], rules: { "no-restricted-imports": "off", ...ownerUrl } },
  {
    files: ["src/db/migrate.ts"],
    rules: { ...restrict(authSchema, system, mint, orgs), "no-restricted-syntax": "off" },
  },
  {
    files: ["src/server/billing/**"],
    rules: { ...restrict(authSchema, system, mint, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/server/billing/processor.ts"],
    rules: { ...restrict(authSchema, mint, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/server/ai/budget.ts", "src/server/kit/rate-limit.ts"],
    rules: { ...restrict(authSchema, system, mint, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/server/endpoints/org.ts", "src/server/endpoints/members.ts"],
    rules: { ...restrict(authSchema, systemSchema, mint, barrel), ...ownerUrl },
  },
  {
    files: ["src/server/mcp/launch.ts"],
    rules: { ...restrict(authSchema, systemSchema, mint, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/server/kit/system-context.ts"],
    rules: { ...restrict(authSchema, systemSchema, orgs, barrel), ...ownerUrl },
  },
  {
    files: ["src/**/*.test.{ts,tsx}", "src/test/**", "src/server/endpoints/__suites__/**"],
    rules: { "no-restricted-imports": "off", "no-restricted-syntax": "off" },
  },
].map((c) => ({ name: "teamboard/boundaries", ...c }));

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...boundaries,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
