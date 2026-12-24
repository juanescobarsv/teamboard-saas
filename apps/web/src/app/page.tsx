import Link from "next/link";
import { redirect } from "next/navigation";
import { SYNTHETIC_NOTICE } from "@/components/shell/auth-card";
import { getEnv } from "@/lib/env";
import { resolveSessionContexts } from "@/server/auth/org-context";

export const dynamic = "force-dynamic";

export default async function Home() {
  const { user, org } = await resolveSessionContexts();
  if (user) redirect(org ? "/boards" : "/onboarding");
  const demo = getEnv().DEMO_MODE;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-4 p-8">
      <h1 className="text-4xl font-semibold tracking-tight">TeamBoard</h1>
      <p className="text-lg text-text-2">
        Multi-tenant team boards with realtime collaboration, roles, audit log and plan-based
        billing.
      </p>
      <div className="flex gap-2">
        <Link
          href="/sign-in"
          className="inline-flex min-h-11 items-center rounded-control bg-accent px-3 text-[13px] font-medium text-on-accent md:min-h-[26px]"
        >
          {demo ? "Try the demo" : "Sign in"}
        </Link>
        <Link
          href="/sign-up"
          className="inline-flex min-h-11 items-center rounded-control border border-border-strong px-3 text-[13px] font-medium text-text md:min-h-[26px]"
        >
          Create account
        </Link>
      </div>
      <p className="text-[12px] text-text-3">{SYNTHETIC_NOTICE}</p>
    </main>
  );
}
