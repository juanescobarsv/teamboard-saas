"use client";

import { ErrorState } from "@/components/ui";

export default function MembersError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorState
      title="Members could not be loaded"
      description="Something went wrong on our side."
      onRetry={reset}
    />
  );
}
