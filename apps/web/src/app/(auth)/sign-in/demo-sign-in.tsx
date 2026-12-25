"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormFailure } from "@/components/shell/auth-card";
import { Button } from "@/components/ui";
import { describeAuthFailure, type AuthFailureView } from "@/lib/auth-client";

export type DemoAccount = {
  org: string;
  orgName: string;
  role: string;
  name: string;
  email: string;
};

/** One-click sign-in as a seeded user. Rendered only when the server has `DEMO_MODE` on. */
export function DemoSignIn({ accounts }: { accounts: DemoAccount[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<AuthFailureView | null>(null);
  const orgs = [...new Set(accounts.map((a) => a.org))];

  async function signIn(a: DemoAccount) {
    setBusy(`${a.org}-${a.role}`);
    setFailure(null);
    try {
      const res = await fetch("/api/auth/demo/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: a.email, organization: a.org }),
      });
      if (!res.ok) {
        setFailure(describeAuthFailure({ status: res.status }, "sign-in"));
        return;
      }
      router.push("/boards");
      router.refresh();
    } catch {
      setFailure(describeAuthFailure(undefined, "sign-in"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      aria-labelledby="demo-heading"
      data-testid="demo-sign-in"
      className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-4"
    >
      <div>
        <h2 id="demo-heading" className="text-[15px] font-semibold text-text">
          Demo accounts
        </h2>
        <p className="text-[12px] text-text-2">
          One click signs you in as a seeded, synthetic user.
        </p>
      </div>
      {failure && <FormFailure view={failure} />}
      {orgs.map((org) => (
        <div key={org} className="flex flex-col gap-1.5">
          <p className="text-[12px] font-medium text-text-2">
            {accounts.find((a) => a.org === org)?.orgName}
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {accounts
              .filter((a) => a.org === org)
              .map((a) => (
                <Button
                  key={a.role}
                  data-testid={`demo-${a.org}-${a.role}`}
                  disabled={busy !== null}
                  onClick={() => void signIn(a)}
                  className="justify-start"
                >
                  <span className="capitalize">{a.role}</span>
                  <span className="truncate text-text-3">{a.name.split(" ")[0]}</span>
                </Button>
              ))}
          </div>
        </div>
      ))}
    </section>
  );
}
