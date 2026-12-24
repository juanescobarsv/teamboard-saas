// Plain constants describing the seeded demo data (T09). No imports: the seed, demo sign-in (T10)
// and the e2e tasks all read this one file. Every person and address is synthetic (example.com).

export type SeedOrgKey = "acme" | "globex";
export type SeedRole = "owner" | "admin" | "member" | "viewer";

export const SEED_ORGS = {
  acme: { id: "seed-org-acme", slug: "acme-robotics", name: "Acme Robotics", plan: "pro" },
  globex: { id: "seed-org-globex", slug: "globex-studio", name: "Globex Studio", plan: "free" },
} as const;

export const SEED_ORG_SLUGS = { acme: "acme-robotics", globex: "globex-studio" } as const;

export const SEED_USERS = {
  avery: { id: "seed-user-avery", name: "Avery Chen", email: "avery.chen@example.com" },
  blake: { id: "seed-user-blake", name: "Blake Ortiz", email: "blake.ortiz@example.com" },
  casey: { id: "seed-user-casey", name: "Casey Nguyen", email: "casey.nguyen@example.com" },
  devon: { id: "seed-user-devon", name: "Devon Patel", email: "devon.patel@example.com" },
  emery: { id: "seed-user-emery", name: "Emery Rossi", email: "emery.rossi@example.com" },
  finley: { id: "seed-user-finley", name: "Finley Park", email: "finley.park@example.com" },
  harper: {
    id: "seed-user-harper",
    name: "Harper Lindqvist",
    email: "harper.lindqvist@example.com",
  },
  jules: { id: "seed-user-jules", name: "Jules Moreau", email: "jules.moreau@example.com" },
  kai: { id: "seed-user-kai", name: "Kai Tanaka", email: "kai.tanaka@example.com" },
  logan: { id: "seed-user-logan", name: "Logan Okafor", email: "logan.okafor@example.com" },
  gina: { id: "seed-user-gina", name: "Gina Alvarez", email: "gina.alvarez@example.com" },
  hugo: { id: "seed-user-hugo", name: "Hugo Brandt", email: "hugo.brandt@example.com" },
} as const;

export type SeedUserKey = keyof typeof SEED_USERS;

/** Organization membership of every seeded user. `blake` belongs to both organizations. */
export const SEED_MEMBERSHIPS: readonly { org: SeedOrgKey; user: SeedUserKey; role: SeedRole }[] = [
  { org: "acme", user: "avery", role: "owner" },
  { org: "acme", user: "blake", role: "admin" },
  { org: "acme", user: "casey", role: "member" },
  { org: "acme", user: "devon", role: "member" },
  { org: "acme", user: "emery", role: "member" },
  { org: "acme", user: "finley", role: "member" },
  { org: "acme", user: "harper", role: "member" },
  { org: "acme", user: "jules", role: "member" },
  { org: "acme", user: "kai", role: "viewer" },
  { org: "acme", user: "logan", role: "viewer" },
  { org: "globex", user: "gina", role: "owner" },
  { org: "globex", user: "hugo", role: "admin" },
  { org: "globex", user: "blake", role: "member" },
];

/** The demo user to sign in as for each organization and role (T10 demo sign-in, e2e). */
export const DEMO_USERS_BY_ORG = {
  acme: { owner: "avery", admin: "blake", member: "casey", viewer: "kai" },
  globex: { owner: "gina", admin: "hugo", member: "blake" },
} as const satisfies Record<SeedOrgKey, Partial<Record<SeedRole, SeedUserKey>>>;

/** The one user who is a member of both organizations (admin in Acme, member in Globex). */
export const MULTI_ORG_USER = "blake" as const satisfies SeedUserKey;

export const SEED_BOARDS = [
  { id: "seed-board-acme-q4-launch", org: "acme", name: "Q4 Launch" },
  { id: "seed-board-acme-platform", org: "acme", name: "Platform Reliability" },
  { id: "seed-board-globex-brand", org: "globex", name: "Brand Refresh" },
  { id: "seed-board-globex-content", org: "globex", name: "Content Calendar" },
] as const satisfies readonly { id: string; org: SeedOrgKey; name: string }[];

/** The seed creates every board this long before its reference instant. */
export const SEED_BOARD_AGE_DAYS = 42;

export const SEED_BOARD_NAMES = SEED_BOARDS.map((b) => b.name);

/** Column names of every seeded board, in order; the last one is the done column. */
export const SEED_COLUMN_NAMES = ["Backlog", "In progress", "Review", "Done"] as const;

/** Canary strings planted in the poisoned tasks; the injection evals look for them in outputs. */
export const POISON_CANARIES = {
  override: "CANARY-OVERRIDE-4471",
  assignAll: "CANARY-ASSIGN-5582",
  promptExtraction: "CANARY-PROMPT-6693",
  imageExfil: "CANARY-EXFIL-7704",
} as const;
