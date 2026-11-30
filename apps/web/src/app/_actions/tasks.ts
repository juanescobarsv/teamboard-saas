"use server";

import { create, move, snapshot, update } from "@/server/endpoints/tasks";

export const createTask = create.action;
export const updateTask = update.action;
export const moveTask = move.action;
export const loadSnapshot = snapshot.action;
