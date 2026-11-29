"use server";

import { create as createEndpoint, remove, setActive } from "@/server/endpoints/org";

export const createOrg = createEndpoint.action;
export const setActiveOrg = setActive.action;
export const deleteOrg = remove.action;
