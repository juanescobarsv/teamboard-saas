import { notFound } from "next/navigation";
import { Gallery } from "./gallery";

export const dynamic = "force-dynamic";

/** Component gallery. 404 unless NODE_ENV=development or DEMO_MODE=true or 1. */
export default function UiGalleryPage() {
  if (process.env.NODE_ENV !== "development" && !["true", "1"].includes(process.env.DEMO_MODE ?? "")) notFound();
  return <Gallery />;
}
