import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Fixtures for the import boundaries (architecture section 5): each rule has source that must
 * fail in a forbidden place and pass in an allowed one. Linted virtually via `lintText`.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));
let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: root });
});

async function rules(filePath: string, code: string): Promise<string[]> {
  const [res] = await eslint.lintText(code, { filePath: `${root}/${filePath}` });
  return res!.messages.filter((m) => m.severity === 2).map((m) => m.ruleId ?? "parse-error");
}

const RESTRICT = "no-restricted-imports";
const SYNTAX = "no-restricted-syntax";

type Fixture = {
  rule: string;
  bad: [string, string][];
  good: [string, string][];
  expected: string;
};

const fixtures: Fixture[] = [
  {
    rule: "pages and components may not import @/db, repositories or system-context",
    expected: RESTRICT,
    bad: [
      ["src/app/(app)/x.tsx", 'import { getDb } from "@/db/client";\nexport const a = getDb;'],
      [
        "src/components/board/x.tsx",
        'import { withOrgTx } from "@/db/tx";\nexport const a = withOrgTx;',
      ],
      ["src/app/(app)/y.tsx", 'import * as r from "@/server/repo/boards";\nexport const a = r;'],
      [
        "src/app/_actions/z.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/components/board/rel.tsx",
        'import { getDb } from "../../db/client";\nexport const a = getDb;',
      ],
      [
        "src/app/(app)/rel.tsx",
        'import * as r from "../../server/repo/boards";\nexport const a = r;',
      ],
      [
        "src/app/_actions/rel.ts",
        'import { systemOrgContext } from "../../server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
    ],
    good: [
      [
        "src/app/_actions/ok.ts",
        'import { createBoard } from "@/server/endpoints/boards";\nexport const a = createBoard;',
      ],
    ],
  },
  {
    rule: "@/db/schema/auth only from server/auth and db/seed",
    expected: RESTRICT,
    bad: [
      [
        "src/server/endpoints/x.ts",
        'import { member } from "@/db/schema/auth";\nexport const a = member;',
      ],
      [
        "src/server/repo/x.ts",
        'import { user } from "../../db/schema/auth";\nexport const a = user;',
      ],
      ["src/app/(app)/x.tsx", 'import { user } from "@/db/schema/auth";\nexport const a = user;'],
      [
        "src/server/endpoints/barrel.ts",
        'import { member } from "@/db/schema";\nexport const a = member;',
      ],
      [
        "src/server/repo/barrel.ts",
        'import { member } from "../../db/schema";\nexport const a = member;',
      ],
      [
        "src/server/repo/barrel2.ts",
        'import * as s from "@/db/schema/index";\nexport const a = s;',
      ],
    ],
    good: [
      [
        "src/server/repo/ok.ts",
        'import { boards } from "@/db/schema/tenant";\nexport const a = boards;',
      ],
      [
        "src/server/auth/ok.ts",
        'import { member } from "@/db/schema/auth";\nexport const a = member;',
      ],
      ["src/db/seed/ok.ts", 'import { member } from "@/db/schema/auth";\nexport const a = member;'],
    ],
  },
  {
    rule: "@/db/schema/system only from billing, ai/budget.ts, kit/rate-limit.ts and src/db",
    expected: RESTRICT,
    bad: [
      [
        "src/server/endpoints/x.ts",
        'import { jobs } from "@/db/schema/system";\nexport const a = jobs;',
      ],
      [
        "src/server/auth/x.ts",
        'import { jobs } from "@/db/schema/system";\nexport const a = jobs;',
      ],
      [
        "src/server/billing/webhook.ts",
        'import { user } from "@/db/schema/auth";\nexport const a = user;',
      ],
      [
        "src/server/endpoints/barrel.ts",
        'import { jobs } from "@/db/schema";\nexport const a = jobs;',
      ],
    ],
    good: [
      [
        "src/server/billing/jobs.ts",
        'import { jobs } from "@/db/schema/system";\nexport const a = jobs;',
      ],
      [
        "src/server/ai/budget.ts",
        'import { llmDailyUsage } from "@/db/schema/system";\nexport const a = llmDailyUsage;',
      ],
      [
        "src/server/kit/rate-limit.ts",
        'import { rateLimits } from "@/db/schema/system";\nexport const a = rateLimits;',
      ],
    ],
  },
  {
    rule: "systemOrgContext only from billing/processor.ts, endpoints/{org,members}.ts and db/seed",
    expected: RESTRICT,
    bad: [
      [
        "src/server/endpoints/tasks.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/server/kit/limits.ts",
        'import { systemOrgContext } from "./system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/app/_actions/org.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/server/billing/webhook.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
    ],
    good: [
      [
        "src/server/billing/processor.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/server/endpoints/org.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/server/endpoints/members.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
      [
        "src/db/seed/world.ts",
        'import { systemOrgContext } from "@/server/kit/system-context";\nexport const a = systemOrgContext;',
      ],
    ],
  },
  {
    rule: "unsafeMintOrgContext only from server/kit/system-context.ts",
    expected: RESTRICT,
    bad: [
      [
        "src/server/endpoints/x.ts",
        'import { unsafeMintOrgContext } from "@/server/auth/org-context";\nexport const a = unsafeMintOrgContext;',
      ],
      [
        "src/server/auth/sibling.ts",
        'import { unsafeMintOrgContext } from "./org-context";\nexport const a = unsafeMintOrgContext;',
      ],
    ],
    good: [
      [
        "src/server/kit/system-context.ts",
        'import { unsafeMintOrgContext } from "@/server/auth/org-context";\nexport const a = unsafeMintOrgContext;',
      ],
    ],
  },
  {
    rule: "server/auth/organizations.ts only from endpoints/{org,members}.ts and server/auth",
    expected: RESTRICT,
    bad: [
      [
        "src/server/endpoints/tasks.ts",
        'import { deleteOrganization } from "@/server/auth/organizations";\nexport const a = deleteOrganization;',
      ],
      [
        "src/server/endpoints/rel.ts",
        'import { deleteOrganization } from "../auth/organizations";\nexport const a = deleteOrganization;',
      ],
      [
        "src/app/_actions/x.ts",
        'import { deleteOrganization } from "@/server/auth/organizations";\nexport const a = deleteOrganization;',
      ],
      [
        "src/server/kit/x.ts",
        'import { deleteOrganization } from "../auth/organizations";\nexport const a = deleteOrganization;',
      ],
    ],
    good: [
      [
        "src/server/endpoints/org.ts",
        'import { deleteOrganization } from "@/server/auth/organizations";\nexport const a = deleteOrganization;',
      ],
      [
        "src/server/endpoints/members.ts",
        'import { deleteOrganization } from "@/server/auth/organizations";\nexport const a = deleteOrganization;',
      ],
      [
        "src/server/auth/other.ts",
        'import { deleteOrganization } from "./organizations";\nexport const a = deleteOrganization;',
      ],
    ],
  },
  {
    rule: "runtime code never reads DATABASE_URL (owner)",
    expected: SYNTAX,
    bad: [
      ["src/server/kit/x.ts", "export const a = process.env.DATABASE_URL;"],
      ["src/lib/x.ts", "export const a = process.env.DATABASE_URL ?? '';"],
      ["src/server/kit/br.ts", 'export const a = process.env["DATABASE_URL"];'],
      [
        "src/server/kit/de.ts",
        "const { DATABASE_URL } = process.env;\nexport const a = DATABASE_URL;",
      ],
      [
        "src/server/kit/ge.ts",
        'import { getEnv } from "@/lib/env";\nexport const a = getEnv().DATABASE_URL;',
      ],
    ],
    good: [
      ["src/db/migrate.ts", "export const a = process.env.DATABASE_URL;"],
      ["src/server/kit/ok.ts", "export const a = process.env.DATABASE_URL_APP;"],
    ],
  },
];

describe("ESLint import boundaries", () => {
  for (const f of fixtures) {
    describe(f.rule, () => {
      it.each(f.bad)(
        "fails in %s",
        async (file, code) => {
          expect(await rules(file, code)).toContain(f.expected);
        },
        30_000,
      );
      it.each(f.good)(
        "passes in %s",
        async (file, code) => {
          expect(await rules(file, code)).not.toContain(f.expected);
        },
        30_000,
      );
    });
  }

  it("does not apply to test files", async () => {
    expect(
      await rules(
        "src/server/endpoints/x.test.ts",
        'import { member } from "@/db/schema/auth";\nexport const a = member;',
      ),
    ).toEqual([]);
  }, 30_000);
});
