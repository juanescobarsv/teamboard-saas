"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormFailure } from "@/components/shell/auth-card";
import { Button, Input } from "@/components/ui";
import type { AuthFailureView } from "@/lib/auth-client";
import { createOrg } from "@/app/_actions/org";

export function OnboardingForm() {
  const router = useRouter();
  const [failure, setFailure] = useState<AuthFailureView | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setFailure(null);
    try {
      const res = await createOrg({ name: String(form.get("name") ?? "") });
      if (!res.ok) {
        setFailure(
          res.error.code === "rate_limited"
            ? {
                kind: "rate_limited",
                title: "Too many attempts",
                description: "Wait a few minutes, then try again.",
              }
            : {
                kind: "error",
                title:
                  res.error.code === "invalid_input" ? "Check the name" : "Something went wrong",
                description:
                  res.error.code === "invalid_input"
                    ? "Use 1 to 80 characters."
                    : "Try again in a moment.",
              },
        );
        return;
      }
      router.push("/boards");
      router.refresh();
    } catch {
      setFailure({
        kind: "error",
        title: "Something went wrong",
        description: "Try again in a moment.",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      {failure && <FormFailure view={failure} />}
      <Input
        label="Organization name"
        name="name"
        required
        maxLength={80}
        placeholder="Acme Robotics"
        hint="You become its owner. You can invite people later."
      />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "Creating" : "Create organization"}
      </Button>
    </form>
  );
}
