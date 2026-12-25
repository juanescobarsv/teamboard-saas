"use client";

import { ErrorState } from "@/components/ui";

export default function RootError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex flex-1 items-center justify-center">
      <ErrorState
        title="Something went wrong"
        description="An unexpected error occurred. Nothing was lost."
        onRetry={reset}
      />
    </main>
  );
}
