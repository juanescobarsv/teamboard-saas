"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormFailure } from "@/components/shell/auth-card";
import { Button, Input } from "@/components/ui";
import { authClient, describeAuthFailure, type AuthFailureView } from "@/lib/auth-client";

export function SignUpForm({ next = null, email = "" }: { next?: string | null; email?: string }) {
  const router = useRouter();
  const [failure, setFailure] = useState<AuthFailureView | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setFailure(null);
    try {
      const { error } = await authClient.signUp.email({
        name: String(form.get("name") ?? ""),
        email: String(form.get("email") ?? ""),
        password: String(form.get("password") ?? ""),
      });
      if (error) {
        setFailure(describeAuthFailure(error, "sign-up"));
        return;
      }
      router.push(next ?? "/onboarding");
      router.refresh();
    } catch {
      setFailure(describeAuthFailure(undefined, "sign-up"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      {failure && <FormFailure view={failure} />}
      <Input label="Name" name="name" autoComplete="name" required maxLength={80} />
      <Input
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        defaultValue={email}
        required
      />
      <Input
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        hint="At least 8 characters."
        required
      />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "Creating account" : "Create account"}
      </Button>
    </form>
  );
}
