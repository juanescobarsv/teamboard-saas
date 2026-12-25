import { redirect } from "next/navigation";
import { AuthCard } from "@/components/shell/auth-card";
import { resolveSessionContexts } from "@/server/auth/org-context";
import { OnboardingForm } from "./onboarding-form";

export const metadata = { title: "Create your organization" };
export const dynamic = "force-dynamic";

/**
 * Lives outside the `(app)` group on purpose: that layout redirects users without an organization
 * here, so a page inside it would redirect to itself forever.
 */
export default async function OnboardingPage() {
  const { user, org } = await resolveSessionContexts();
  if (!user) redirect("/sign-in");
  if (org) redirect("/boards");
  return (
    <AuthCard
      title="Create your organization"
      description="Boards, members and billing belong to an organization."
    >
      <OnboardingForm />
    </AuthCard>
  );
}
