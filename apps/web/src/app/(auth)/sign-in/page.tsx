import Link from "next/link";
import { AuthCard } from "@/components/shell/auth-card";
import { getEnv } from "@/lib/env";
import { demoAccounts } from "@/server/auth/demo-plugin";
import { authQuery, safeReturnTo } from "@/lib/return-to";
import { DemoSignIn } from "./demo-sign-in";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in" };
// DEMO_MODE is read at request time, never baked into the build.
export const dynamic = "force-dynamic";

type SearchParams = Promise<{ next?: string | string[]; email?: string | string[] }>;

export default async function SignInPage({ searchParams }: { searchParams?: SearchParams }) {
  const sp = (await searchParams) ?? {};
  const next = safeReturnTo(sp.next);
  const rawEmail = Array.isArray(sp.email) ? sp.email[0] : sp.email;
  const email = next ? (rawEmail ?? "") : "";
  const demo = getEnv().DEMO_MODE;
  return (
    <AuthCard
      title="Sign in"
      description="Welcome back to TeamBoard."
      footer={
        <>
          New here?{" "}
          <Link
            href={`/sign-up${authQuery(next, email)}`}
            className="text-accent underline underline-offset-2"
          >
            Create an account
          </Link>
        </>
      }
    >
      <SignInForm next={next} email={email} />
      {demo && <DemoSignIn accounts={demoAccounts()} />}
    </AuthCard>
  );
}
