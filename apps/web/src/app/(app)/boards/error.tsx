"use client";

import { ErrorState } from "@/components/ui";

export default function BoardsError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorState
      title="Boards could not be loaded"
      description="Something went wrong on our side."
      onRetry={reset}
    />
  );
}
