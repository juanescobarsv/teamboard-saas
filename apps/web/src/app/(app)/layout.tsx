import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { OrgHeader } from "@/components/shell/org-header";
import { PaletteData } from "@/components/palette/palette-data";
import { Shell } from "@/components/shell/shell";
import { Skeleton } from "@/components/ui";
import { resolveSessionContexts } from "@/server/auth/org-context";

/**
 * Signed-out visitors go to /sign-in, users without an active organization to /onboarding. The shell
 * paints immediately; the organization name and plan badge (`org.current`) stream in behind it.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user, org } = await resolveSessionContexts();
  if (!user) redirect("/sign-in");
  if (!org) redirect("/onboarding");
  return (
    <Shell
      role={org.role}
      paletteSlot={
        <Suspense fallback={null}>
          <PaletteData ctx={org} user={user} />
        </Suspense>
      }
      orgSlot={
        <Suspense fallback={<Skeleton className="h-5 w-32" />}>
          <OrgHeader ctx={org} user={user} />
        </Suspense>
      }
    >
      {children}
    </Shell>
  );
}
