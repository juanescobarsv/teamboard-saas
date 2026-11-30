"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { setActiveOrg } from "@/app/_actions/org";
import { Button, useToast } from "@/components/ui";
import { authClient } from "@/lib/auth-client";

export type SwitcherOrg = { id: string; name: string; role: string };

/** Lists the caller's organizations (`org.listMine`) and switches with `org.setActive`. */
export function OrgSwitcher({ orgs, activeId }: { orgs: SwitcherOrg[]; activeId: string }) {
  const router = useRouter();
  const { show } = useToast();
  const [pending, setPending] = useState(false);
  if (orgs.length < 2) return null;

  async function onChange(organizationId: string) {
    if (organizationId === activeId) return;
    setPending(true);
    try {
      const res = await setActiveOrg({ organizationId });
      if (!res.ok) {
        show({ title: "Could not switch organization", tone: "error" });
        return;
      }
      // A board URL of the previous organization would 404 in the new one.
      router.push("/boards");
      router.refresh();
    } finally {
      setPending(false);
    }
  }

  return (
    <select
      aria-label="Switch organization"
      data-testid="org-switcher"
      value={activeId}
      disabled={pending}
      onChange={(e) => void onChange(e.target.value)}
      className="min-h-11 w-full rounded-control border border-border-strong bg-surface px-2 text-[12px] text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent md:min-h-[26px]"
    >
      {orgs.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name} ({o.role})
        </option>
      ))}
    </select>
  );
}

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="ghost"
      disabled={pending}
      data-testid="sign-out"
      onClick={async () => {
        setPending(true);
        try {
          await authClient.signOut();
        } finally {
          router.push("/sign-in");
          router.refresh();
        }
      }}
    >
      Sign out
    </Button>
  );
}
