import { createAuthClient } from "better-auth/react";

/** Browser client for Better Auth. Same origin, so no base URL; only the allowlisted routes exist. */
export const authClient = createAuthClient();

export type AuthFlow = "sign-in" | "sign-up";
export type AuthFailure = { status?: number; code?: string; message?: string } | null | undefined;
export type AuthFailureView = {
  kind: "rate_limited" | "error";
  title: string;
  description: string;
};

/** Designed copy for auth failures: never the raw server text. */
export function describeAuthFailure(error: AuthFailure, flow: AuthFlow): AuthFailureView {
  const code = (error?.code ?? "").toUpperCase();
  if (error?.status === 429) {
    return {
      kind: "rate_limited",
      title: "Too many attempts",
      description: "Wait a minute, then try again.",
    };
  }
  if (flow === "sign-in" && (error?.status === 401 || code.includes("INVALID"))) {
    return {
      kind: "error",
      title: "Email or password is incorrect",
      description: "Check both and try again.",
    };
  }
  if (flow === "sign-up" && code.includes("USER_ALREADY_EXISTS")) {
    return {
      kind: "error",
      title: "That email already has an account",
      description: "Sign in instead, or use another address.",
    };
  }
  if (flow === "sign-up" && (error?.status === 400 || code.includes("PASSWORD"))) {
    return {
      kind: "error",
      title: "Check your details",
      description: "Use a valid email and a password of at least 8 characters.",
    };
  }
  return {
    kind: "error",
    title: "Something went wrong",
    description: "Try again in a moment.",
  };
}
