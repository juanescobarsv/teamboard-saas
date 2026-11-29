import { Badge, StatusBadge } from "@/components/ui";

export type SystemBadge = { id: "synthetic" | "billing" | "ai"; label: string };

/** Pure: derives the environment badges from env values. Tolerant on purpose; it must never break a page. */
export function systemBadges(env: Record<string, string | undefined> = process.env): SystemBadge[] {
  const billing = env.BILLING_PROVIDER === "stripe" ? "Billing: Stripe test" : "Billing: fake";
  const ai = env.AI_PROVIDER?.trim() || "replay";
  return [
    { id: "synthetic", label: "Synthetic data" },
    { id: "billing", label: billing },
    { id: "ai", label: `AI: ${ai}` },
  ];
}

/** Slim strip rendered by the root layout so every page, auth pages included, carries the badges. Server component. */
export function SystemBadges({ env }: { env?: Record<string, string | undefined> }) {
  return (
    <div
      data-testid="system-badges"
      role="group"
      aria-label="Environment"
      className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-1"
    >
      {systemBadges(env).map((b) =>
        b.id === "synthetic" ? (
          <StatusBadge key={b.id} status="warning">
            {b.label}
          </StatusBadge>
        ) : (
          <Badge key={b.id} data-badge={b.id}>
            {b.label}
          </Badge>
        ),
      )}
    </div>
  );
}
