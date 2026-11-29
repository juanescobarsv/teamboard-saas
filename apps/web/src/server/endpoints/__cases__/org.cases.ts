import { defineCases } from "../__suites__/cases";

export default defineCases("org", {
  "org.current": { input: () => ({}), isolation: "own_only" },
  "org.listMine": { input: () => ({}), isolation: "own_only" },
  "org.create": { input: () => ({ name: "Created by a suite" }), isolation: "own_only" },
  "org.setActive": { input: (w) => ({ organizationId: w.a.id }), isolation: "not_found" },
  "org.delete": { input: () => ({}), isolation: "own_only" },
});
