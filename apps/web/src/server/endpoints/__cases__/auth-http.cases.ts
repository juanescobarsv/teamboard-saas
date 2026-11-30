import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import { defineCases } from "../__suites__/cases";
import { getEnv } from "@/lib/env";
import { authGet, authPost } from "../system";

const url = (path: string) => `http://localhost:3000/api/auth${path}`;
const json = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(url(path), {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

/** The T03 allowlist, exercised through the registered route handlers (not the bare wrapper). */
export default defineCases("auth-http", {
  "system.auth.get": {
    input: () => ({}),
    isolation: "public",
    check: async () => {
      expect((await authGet.handler(new Request(url("/get-session")))).status).toBe(200);
      for (const path of ["/organization/list", "/list-sessions", "/sign-in/email", "/nope"]) {
        const res = await authGet.handler(new Request(url(path)));
        expect(res.status, `GET ${path}`).toBe(404);
      }
    },
  },
  "system.auth.post": {
    input: () => ({}),
    isolation: "public",
    check: async () => {
      const email = `http-${randomBytes(4).toString("hex")}@example.test`;
      const password = randomBytes(12).toString("hex");
      const up = await authPost.handler(json("/sign-up/email", { name: "Http", email, password }));
      expect(up.status).toBe(200);
      const cookie = up.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const session = await authGet.handler(
        new Request(url("/get-session"), { headers: { cookie } }),
      );
      expect((await session.json()).user.email).toBe(email);
      expect((await authPost.handler(json("/sign-in/email", { email, password }))).status).toBe(
        200,
      );
      const wrong = await authPost.handler(
        json("/sign-in/email", { email, password: `${password}x` }),
      );
      expect(wrong.status).toBe(401);
      // Organization plugin paths are closed: those mutations go through our own actions.
      for (const path of [
        "/organization/create",
        "/organization/delete",
        "/organization/set-active",
      ]) {
        const res = await authPost.handler(json(path, {}, { cookie }));
        expect(res.status, `POST ${path}`).toBe(404);
      }
      // Demo sign-in is part of the HTTP surface only with DEMO_MODE on (T10); the suite runs it off.
      if (!getEnv().DEMO_MODE) {
        const demo = await authPost.handler(json("/demo/sign-in", { email }, { cookie }));
        expect(demo.status, "POST /demo/sign-in").toBe(404);
      }
      expect((await authPost.handler(json("/sign-out", {}, { cookie }))).status).toBe(200);
    },
  },
});
