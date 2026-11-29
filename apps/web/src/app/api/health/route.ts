import { assertAppRole } from "@/db/assert-app-role";
import { getDb } from "@/db/client";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await assertAppRole(getDb());
    return Response.json({ db: "ok", rls: "enforced" });
  } catch {
    // No detail in the body: keep error text out of an unauthenticated response.
    return Response.json({ db: "error", rls: "unverified" }, { status: 503 });
  }
}
