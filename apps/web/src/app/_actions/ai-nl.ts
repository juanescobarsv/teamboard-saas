"use server";

import { draftTask as draftTaskEndpoint } from "@/server/endpoints/ai-nl";

export const draftTask = draftTaskEndpoint.action;
