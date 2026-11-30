import Link from "next/link";
import { AuthCard } from "@/components/shell/auth-card";
import { getEnv } from "@/lib/env";
import { demoAccounts } from "@/server/auth/demo-plugin";
import { DemoSignIn } from "./demo-sign-in";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in" };
// DEMO_MODE is read at request time, never baked into the build.
export const dynamic = "force-dynamic";

export default function SignInPage() {
  const demo = getEnv().DEMO_MODE;
  return (
    <AuthCard
      title="Sign in"
      description="Welcome back to TeamBoard."
      footer={
        <>
          New here?{" "}
          <Link href="/sign-up" className="text-accent underline underline-offset-2">
            Create an account
          </Link>
        </>
      }
    >
      <SignInForm />
      {demo && <DemoSignIn accounts={demoAccounts()} />}
    </AuthCard>
  );
}
