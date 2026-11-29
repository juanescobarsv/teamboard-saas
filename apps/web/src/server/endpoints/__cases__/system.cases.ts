import { expect } from "vitest";
import { defineCases } from "../__suites__/cases";
import { health } from "../system";

export default defineCases("system", {
  "system.health": {
    input: () => ({}),
    isolation: "public",
    check: async () => {
      const res = await health.handler(new Request("http://localhost:3000/api/health"));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ db: "ok", rls: "enforced" });
    },
  },
});
