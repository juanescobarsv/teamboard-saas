"use client";

import { ErrorState } from "@/components/ui";

export default function SectionError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorState
      title="This page could not be loaded"
      description="Something went wrong on our side."
      onRetry={reset}
    />
  );
}
