import { billingWebhook } from "@/server/endpoints/billing-webhook";

export const dynamic = "force-dynamic";

export const POST = billingWebhook.handler;
