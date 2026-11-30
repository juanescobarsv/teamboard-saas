import { weeklySummary } from "@/server/endpoints/ai-summary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export const POST = weeklySummary.handler;
