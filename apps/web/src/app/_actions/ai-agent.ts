"use server";

import {
  auditDigest as auditDigestEndpoint,
  bottlenecksRun as bottlenecksRunEndpoint,
  triageApply as triageApplyEndpoint,
  triageRun as triageRunEndpoint,
} from "@/server/endpoints/ai-agent";

export const triageRun = triageRunEndpoint.action;
export const triageApply = triageApplyEndpoint.action;
export const bottlenecksRun = bottlenecksRunEndpoint.action;
export const auditDigest = auditDigestEndpoint.action;
