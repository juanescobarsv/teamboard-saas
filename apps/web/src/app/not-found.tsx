import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-3 px-4 py-16 text-center">
      <h1 className="text-[15px] font-semibold text-text">404: page not found</h1>
      <p className="text-[13px] text-text-2">This page could not be found.</p>
      <Link href="/boards" className="text-[13px] text-accent underline">
        Go to your boards
      </Link>
    </main>
  );
}
