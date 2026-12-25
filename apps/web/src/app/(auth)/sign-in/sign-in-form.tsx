"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormFailure } from "@/components/shell/auth-card";
import { Button, Input } from "@/components/ui";
import { authClient, describeAuthFailure, type AuthFailureView } from "@/lib/auth-client";

export function SignInForm({ next = null, email = "" }: { next?: string | null; email?: string }) {
  const router = useRouter();
  const [failure, setFailure] = useState<AuthFailureView | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setFailure(null);
    try {
      const { error } = await authClient.signIn.email({
        email: String(form.get("email") ?? ""),
        password: String(form.get("password") ?? ""),
      });
      if (error) {
        setFailure(describeAuthFailure(error, "sign-in"));
        return;
      }
      // The app layout sends a user without an organization on to /onboarding.
      router.push(next ?? "/boards");
      router.refresh();
    } catch {
      setFailure(describeAuthFailure(undefined, "sign-in"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate={false}>
      {failure && <FormFailure view={failure} />}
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
        autoComplete="current-password"
        required
      />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "Signing in" : "Sign in"}
      </Button>
    </form>
  );
}
