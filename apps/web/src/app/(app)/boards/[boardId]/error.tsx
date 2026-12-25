"use client";

import { ErrorState } from "@/components/ui";

export default function BoardError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorState
      title="The board could not be loaded"
      description="Something went wrong on our side."
      onRetry={reset}
    />
  );
}
