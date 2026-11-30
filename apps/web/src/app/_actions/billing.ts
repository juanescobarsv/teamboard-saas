"use server";

import {
  cancel,
  completeFakeCheckout,
  listEvents,
  overview,
  redeliver,
  resume,
  retryJobs,
  startCheckout,
} from "@/server/endpoints/billing";

export const getBillingOverview = overview.action;
export const startBillingCheckout = startCheckout.action;
export const completeBillingFakeCheckout = completeFakeCheckout.action;
export const cancelSubscription = cancel.action;
export const resumeSubscription = resume.action;
export const listBillingEvents = listEvents.action;
export const redeliverBillingEvent = redeliver.action;
export const retryBillingJobs = retryJobs.action;
