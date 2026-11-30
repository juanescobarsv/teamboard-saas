import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signPayload, verifySignature, WEBHOOK_TOLERANCE_SECONDS } from "./signing";

describe("verifySignature", () => {
  const secret = randomBytes(24).toString("hex");
  const body = JSON.stringify({ id: "evt_unit", object: "event", type: "invoice.paid" });
  const at = Date.UTC(2026, 0, 1, 12, 0, 0);
  const verifyAt = (signedAtMs: number, header = signPayload(body, secret, signedAtMs)) =>
    verifySignature(body, header, secret, at) !== null;

  it("accepts a header signed inside the tolerance, past or future", () => {
    expect(verifyAt(at)).toBe(true);
    expect(verifyAt(at - (WEBHOOK_TOLERANCE_SECONDS - 1) * 1000)).toBe(true);
    expect(verifyAt(at + (WEBHOOK_TOLERANCE_SECONDS - 1) * 1000)).toBe(true);
  });

  it("rejects a header signed outside the tolerance, on either side of now", () => {
    expect(verifyAt(at - (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000)).toBe(false);
    expect(verifyAt(at + (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000)).toBe(false);
    expect(verifyAt(at + 7 * 86_400_000)).toBe(false);
    expect(verifyAt(86_400_000)).toBe(false); // a day after the epoch (0 would mean "now" to the SDK)
  });

  it("returns the parsed event for a valid delivery", () => {
    expect(verifySignature(body, signPayload(body, secret, at), secret, at)?.id).toBe("evt_unit");
  });

  it("rejects missing, empty and malformed headers and a header without a timestamp", () => {
    const good = signPayload(body, secret, at);
    const v1 = good.split(",v1=")[1]!;
    for (const header of [null, "", "garbage", "t=abc,v1=" + v1, `v1=${v1}`, "t=,v1=" + v1]) {
      expect(verifySignature(body, header, secret, at)).toBeNull();
    }
  });

  it("rejects a body, secret or header timestamp that does not match the signature", () => {
    const good = signPayload(body, secret, at);
    expect(verifySignature(`${body} `, good, secret, at)).toBeNull();
    expect(verifySignature(body, good, `${secret}x`, at)).toBeNull();
    const t = Math.floor(at / 1000);
    expect(verifySignature(body, good.replace(`t=${t}`, `t=${t + 1}`), secret, at)).toBeNull();
  });
});
