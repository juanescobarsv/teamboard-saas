"use server";

import { create, move, update } from "@/server/endpoints/tasks";

export const createTask = create.action;
export const updateTask = update.action;
export const moveTask = move.action;
