import Link from "next/link";
import { StatusBadge } from "@/components/ui";

export type AiFailure =
  | "replay_miss"
  | "limit_reached"
  | "daily_guard"
  | "rate_limited"
  | "unavailable"
  | "forbidden"
  | "error";

/** Classifies an error code (and message, for the daily guard) from an action or HTTP result. */
export function classifyFailure(code: string | undefined, message?: string): AiFailure {
  if (code === "limit_reached") return "limit_reached";
  if (code === "replay_miss") return "replay_miss";
  if (code === "rate_limited") return "rate_limited";
  if (code === "forbidden") return "forbidden";
  if (code === "unavailable") return /daily/i.test(message ?? "") ? "daily_guard" : "unavailable";
  return "error";
}

const COPY: Record<AiFailure, { status: "warning" | "critical"; title: string; body: string }> = {
  replay_miss: {
    status: "warning",
    title: "No recording for that sentence",
    body: "This deployment replays recorded answers. Try one of the recorded sentences, or fill the task in by hand.",
  },
  limit_reached: {
    status: "warning",
    title: "Monthly AI limit reached",
    body: "Your plan has no AI actions left this month.",
  },
  daily_guard: {
    status: "warning",
    title: "Daily AI limit reached",
    body: "The shared daily allowance for live AI calls is used up. It resets at 00:00 UTC.",
  },
  rate_limited: {
    status: "warning",
    title: "Too many AI requests",
    body: "Wait a few minutes, then try again.",
  },
  unavailable: {
    status: "critical",
    title: "AI is unavailable",
    body: "The AI provider could not be reached. Nothing was charged. Try again shortly.",
  },
  forbidden: {
    status: "critical",
    title: "Not allowed",
    body: "Your role cannot use AI features here.",
  },
  error: { status: "critical", title: "Something went wrong", body: "Try again." },
};

/** `replay_miss` where the input is a board, not a sentence. */
const BOARD_MISS: (typeof COPY)["replay_miss"] = {
  status: "warning",
  title: "No recording for this board",
  body: "This deployment replays recorded answers, and only the seeded demo boards have one. Open a seeded board to see this feature.",
};

export function FailureNotice({
  failure,
  subject = "sentence",
}: {
  failure: AiFailure;
  subject?: "sentence" | "board";
}) {
  const c = failure === "replay_miss" && subject === "board" ? BOARD_MISS : COPY[failure];
  return (
    <div
      role="alert"
      data-failure={failure}
      className="flex flex-col gap-1.5 rounded-panel border border-border p-3 text-[13px]"
    >
      <StatusBadge status={c.status}>{c.title}</StatusBadge>
      <p className="text-text-2">{c.body}</p>
      {failure === "limit_reached" && (
        <Link href="/billing" className="w-fit text-accent underline">
          Upgrade your plan
        </Link>
      )}
    </div>
  );
}
