import Link from "next/link";
import { AuthCard } from "@/components/shell/auth-card";
import { authQuery, safeReturnTo } from "@/lib/return-to";
import { SignUpForm } from "./sign-up-form";

export const metadata = { title: "Create account" };

type SearchParams = Promise<{ next?: string | string[]; email?: string | string[] }>;

export default async function SignUpPage({ searchParams }: { searchParams?: SearchParams }) {
  const sp = (await searchParams) ?? {};
  const next = safeReturnTo(sp.next);
  const rawEmail = Array.isArray(sp.email) ? sp.email[0] : sp.email;
  const email = next ? (rawEmail ?? "") : "";
  return (
    <AuthCard
      title="Create your account"
      description="Next you will name your organization."
      footer={
        <>
          Already have an account?{" "}
          <Link
            href={`/sign-in${authQuery(next, email)}`}
            className="text-accent underline underline-offset-2"
          >
            Sign in
          </Link>
        </>
      }
    >
      <SignUpForm next={next} email={email} />
    </AuthCard>
  );
}
