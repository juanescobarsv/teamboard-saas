import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/shell/auth-card";
import { ROLE_LABEL } from "@/components/members/messages";
import { acceptInvitePath, authQuery } from "@/lib/return-to";
import { resolveSessionContexts } from "@/server/auth/org-context";
import { getInvitation } from "@/server/endpoints/members";
import { AcceptButton } from "./accept-button";

export const metadata = { title: "Accept invitation" };
export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;
type SearchParams = Promise<{ email?: string | string[] }>;

const BLOCKED = {
  expired: {
    title: "This invitation has expired",
    text: "Invitations last 48 hours. Ask an admin to send a new one.",
  },
  revoked: {
    title: "This invitation was revoked",
    text: "An admin cancelled it. Ask them for a new invitation if this is a mistake.",
  },
  accepted: {
    title: "This invitation was already used",
    text: "You can open your boards from the app.",
  },
} as const;

/**
 * The invitee's page. Signed-out visitors go to sign-up with the return URL and the invited address
 * prefilled. A signed-in user whose address differs (or an unknown ID) sees one designed "wrong
 * account" state: the server answers `not_found` for both, so nothing leaks about the invitation.
 */
export default async function AcceptInvitePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams?: SearchParams;
}) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const { user } = await resolveSessionContexts();
  if (!user) {
    const email = Array.isArray(sp.email) ? sp.email[0] : sp.email;
    redirect(`/sign-up${authQuery(acceptInvitePath(id), email)}`);
  }
  const res = await getInvitation.run(user, { invitationId: id });

  if (!res.ok) {
    return (
      <AuthCard
        title="This invitation is not for this account"
        description={`You are signed in as ${user.email}.`}
        footer={
          <Link href="/boards" className="text-accent underline underline-offset-2">
            Go to your boards
          </Link>
        }
      >
        <p data-testid="invite-wrong-account" className="text-[13px] text-text-2">
          The invitation does not exist or was sent to a different address. Sign out and sign in
          with the invited address, or ask for a new invitation.
        </p>
        <Link
          href={`/sign-in${authQuery(acceptInvitePath(id))}`}
          className="text-[13px] text-accent underline underline-offset-2"
        >
          Use a different account
        </Link>
      </AuthCard>
    );
  }

  const inv = res.data;
  if (inv.status !== "pending") {
    const view = BLOCKED[inv.status];
    return (
      <AuthCard title={view.title} description={inv.organizationName}>
        <p data-testid={`invite-${inv.status}`} className="text-[13px] text-text-2">
          {view.text}
        </p>
        <Link href="/boards" className="text-[13px] text-accent underline underline-offset-2">
          Go to your boards
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title={`Join ${inv.organizationName}`}
      description={`You were invited as ${ROLE_LABEL[inv.role]}.`}
    >
      <AcceptButton invitationId={inv.id} />
    </AuthCard>
  );
}
