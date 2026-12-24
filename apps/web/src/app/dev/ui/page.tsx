import { notFound } from "next/navigation";
import { Gallery } from "./gallery";

export const dynamic = "force-dynamic";

/** Component gallery. 404 unless NODE_ENV=development. */
export default function UiGalleryPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <Gallery />;
}
