import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HANDLED_EVENT_TYPES } from "@teamboard/shared/billing";
import { dbAvailable } from "@/test/db-harness";
import { settleBackground } from "../jobs";
import { drainBillingJobs } from "../processor";
import { signPayload, WEBHOOK_TOLERANCE_SECONDS } from "../signing";
import { createSuite, type Suite } from "./support";

/**
 * T30 criterion 3: a tampered body, a wrong secret or a timestamp outside 5 minutes is rejected
 * with 400 and nothing is persisted, through the HTTP route handler and the direct call alike.
 */
describe.skipIf(!dbAvailable)("webhook tamper resistance", () => {
  let s: Suite;
  const secret = () => process.env.BILLING_FAKE_WEBHOOK_SECRET!;
  const DAY = 86_400_000;

  beforeAll(async () => {
    s = await createSuite();
  }, 120_000);
  afterAll(() => s.close());
  beforeEach(() => s.reset());
  afterEach(() => settleBackground());

  type Delivery = { raw: string; header: string | null };
  type Signed = ReturnType<Suite["signedEvent"]>;
  type Mutation = { name: string; apply: (e: Signed) => Delivery };

  const withHeader = (e: Signed, edit: (h: { t: string; v1: string }) => string): Delivery => {
    const [t, v1] = e.sig.split(",").map((p) => p.split("=")[1]!) as [string, string];
    return { raw: e.raw, header: edit({ t, v1 }) };
  };
  const flipLast = (hex: string) => hex.slice(0, -1) + (hex.endsWith("0") ? "1" : "0");
  const signedAt = (e: Signed, atMs: number): Delivery => ({
    raw: e.raw,
    header: signPayload(e.raw, secret(), atMs),
  });

  const body: Mutation[] = [
    { name: "trailing space", apply: (e) => ({ raw: `${e.raw} `, header: e.sig }) },
    { name: "trailing newline", apply: (e) => ({ raw: `${e.raw}\n`, header: e.sig }) },
    { name: "one character appended", apply: (e) => ({ raw: `${e.raw}x`, header: e.sig }) },
    { name: "last character removed", apply: (e) => ({ raw: e.raw.slice(0, -1), header: e.sig }) },
    { name: "empty body", apply: (e) => ({ raw: "", header: e.sig }) },
    {
      name: "pretty-printed (re-serialized)",
      apply: (e) => ({ raw: JSON.stringify(JSON.parse(e.raw), null, 2), header: e.sig }),
    },
    {
      name: "event ID changed",
      apply: (e) => ({ raw: e.raw.replace(e.id, `${e.id}_x`), header: e.sig }),
    },
    {
      name: "customer swapped for another organization's",
      apply: (e) => ({
        raw: e.raw.replace(/"customer":"[^"]+"/, `"customer":"${s.w.a.customer.id}"`),
        header: e.sig,
      }),
    },
    {
      name: "type changed to another handled type",
      apply: (e) => ({
        raw: e.raw.replace(
          e.type,
          HANDLED_EVENT_TYPES.find((t) => t !== e.type)!,
        ),
        header: e.sig,
      }),
    },
  ];

  const secrets: Mutation[] = [
    {
      name: "random secret",
      apply: (e) => ({ raw: e.raw, header: signPayload(e.raw, randomBytes(24).toString("hex")) }),
    },
    {
      name: "another random secret",
      apply: (e) => ({ raw: e.raw, header: signPayload(e.raw, randomBytes(24).toString("hex")) }),
    },
    {
      name: "the real secret plus a character",
      apply: (e) => ({ raw: e.raw, header: signPayload(e.raw, `${secret()}x`) }),
    },
    {
      name: "the real secret minus a character",
      apply: (e) => ({ raw: e.raw, header: signPayload(e.raw, secret().slice(0, -1)) }),
    },
    {
      name: "the real secret in upper case",
      apply: (e) => ({ raw: e.raw, header: signPayload(e.raw, secret().toUpperCase()) }),
    },
  ];

  const timestamps: Mutation[] = [
    {
      name: "301 s old",
      apply: (e) => signedAt(e, Date.now() - (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000),
    },
    { name: "an hour old", apply: (e) => signedAt(e, Date.now() - 3_600_000) },
    { name: "a week old", apply: (e) => signedAt(e, Date.now() - 7 * DAY) },
    // Not 0: the SDK's test helper treats a zero timestamp as "now".
    { name: "a day after the epoch", apply: (e) => signedAt(e, DAY) },
    { name: "an hour in the future", apply: (e) => signedAt(e, Date.now() + 3_600_000) },
    { name: "a week in the future", apply: (e) => signedAt(e, Date.now() + 7 * DAY) },
    {
      name: "timestamp edited after signing (inside the window)",
      apply: (e) => withHeader(e, ({ t, v1 }) => `t=${Number(t) + 1},v1=${v1}`),
    },
  ];

  const headers: Mutation[] = [
    { name: "no header", apply: (e) => ({ raw: e.raw, header: null }) },
    { name: "empty header", apply: (e) => ({ raw: e.raw, header: "" }) },
    { name: "garbage header", apply: (e) => ({ raw: e.raw, header: "not a signature" }) },
    { name: "no timestamp", apply: (e) => withHeader(e, ({ v1 }) => `v1=${v1}`) },
    { name: "no v1 signature", apply: (e) => withHeader(e, ({ t }) => `t=${t}`) },
    { name: "non-numeric timestamp", apply: (e) => withHeader(e, ({ v1 }) => `t=abc,v1=${v1}`) },
    { name: "empty signature", apply: (e) => withHeader(e, ({ t }) => `t=${t},v1=`) },
    {
      name: "signature with one hex digit changed",
      apply: (e) => withHeader(e, ({ t, v1 }) => `t=${t},v1=${flipLast(v1)}`),
    },
    { name: "only a v0 signature", apply: (e) => withHeader(e, ({ t, v1 }) => `t=${t},v0=${v1}`) },
    {
      name: "another event's valid signature",
      apply: (e) => ({ raw: e.raw, header: s.signedEvent(e.type, s.w.b.customer.id).sig }),
    },
  ];

  const matrix: [string, Mutation[]][] = [
    ["tampered body", body],
    ["wrong secret", secrets],
    ["timestamp outside 5 minutes", timestamps],
    ["malformed header", headers],
  ];

  const channels = {
    route: async (d: Delivery) => (await s.post(d.raw, d.header)).status,
    direct: async (d: Delivery) => (await s.deliver(d.raw, d.header, s.plainFake())).status,
  };

  it("accepts the untampered delivery through both channels (the matrix is not trivially red)", async () => {
    for (const type of HANDLED_EVENT_TYPES) {
      for (const channel of Object.values(channels)) {
        const e = s.signedEvent(type, s.w.b.customer.id);
        s.install(s.plainFake());
        expect(await channel({ raw: e.raw, header: e.sig })).toBe(200);
      }
    }
  });

  describe.each(matrix)("%s", (_group, mutations) => {
    it.each(Object.keys(channels) as (keyof typeof channels)[])(
      "is rejected with 400 and nothing persisted, via the %s, for every handled type",
      async (channel) => {
        s.install(s.plainFake());
        const before = await s.snapshot();
        const failures: string[] = [];
        let attempts = 0;
        for (const type of HANDLED_EVENT_TYPES) {
          for (const m of mutations) {
            const e = s.signedEvent(type, s.w.b.customer.id);
            attempts += 1;
            const status = await channels[channel](m.apply(e));
            if (status !== 400) failures.push(`${type} / ${m.name}: ${status}`);
          }
        }
        expect(attempts).toBe(HANDLED_EVENT_TYPES.length * mutations.length);
        expect(failures).toEqual([]);
        expect(await s.snapshot()).toEqual(before);
      },
    );
  });

  it("answers the route with a body that says nothing about why", async () => {
    s.install(s.plainFake());
    const e = s.signedEvent("invoice.paid", s.w.b.customer.id);
    const res = await s.post(`${e.raw} `, e.sig);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_signature" });
  });

  it("logs a rejected delivery as an outcome only, never the payload or the header", async () => {
    const lines: Record<string, string>[] = [];
    const e = s.signedEvent("invoice.paid", s.w.b.customer.id);
    const res = await s.deliver(`${e.raw} `, e.sig, s.plainFake(), { log: (l) => lines.push(l) });
    expect(res).toEqual({ status: 400, outcome: "invalid" });
    expect(lines).toEqual([{ outcome: "invalid" }]);
  });

  it("a rejected delivery does not stop the same event arriving properly afterwards", async () => {
    const fake = s.plainFake();
    s.install(fake);
    const e = s.signedEvent("invoice.paid", s.w.b.customer.id);
    expect((await s.post(`${e.raw} `, e.sig)).status).toBe(400);
    expect((await s.deliver(e.raw, e.sig, fake)).outcome).toBe("received");
    await drainBillingJobs(fake);
    expect(
      await s.scalar(sql`select count(*)::int as n from webhook_events where id = ${e.id}`),
    ).toBe(1);
  });

  describe("the 5 minute window, with the receive time fixed", () => {
    const at = Date.UTC(2026, 5, 1, 12, 0, 0);
    const outcome = (signedAtMs: number) => {
      const e = s.signedEvent("invoice.paid", s.w.b.customer.id);
      return s
        .deliver(e.raw, signPayload(e.raw, secret(), signedAtMs), s.plainFake(), { now: () => at })
        .then((r) => r.status);
    };

    it("accepts up to the tolerance on both sides and rejects beyond it", async () => {
      const limit = WEBHOOK_TOLERANCE_SECONDS * 1000;
      expect(await outcome(at)).toBe(200);
      expect(await outcome(at - limit + 1_000)).toBe(200);
      expect(await outcome(at + limit - 1_000)).toBe(200);
      expect(await outcome(at - limit - 1_000)).toBe(400);
      expect(await outcome(at + limit + 1_000)).toBe(400);
    });
  });
});
