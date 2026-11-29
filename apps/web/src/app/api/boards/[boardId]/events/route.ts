import { boardEvents } from "@/server/endpoints/realtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = boardEvents.handler;
