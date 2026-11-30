"use server";

import { archive, create, rename } from "@/server/endpoints/boards";

export const createBoard = create.action;
export const renameBoard = rename.action;
export const archiveBoard = archive.action;
