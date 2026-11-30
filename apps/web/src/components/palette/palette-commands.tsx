"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { setActiveOrg } from "@/app/_actions/org";
import { registerCommand } from "@/lib/commands";

export type PaletteBoard = { id: string; name: string };
export type PaletteOrg = { id: string; name: string };

/** Registers one command per board (`boards.list`) and per other organization (`org.listMine`). Renders nothing. */
export function PaletteCommands({
  boards,
  orgs,
  activeOrgId,
}: {
  boards: PaletteBoard[];
  orgs: PaletteOrg[];
  activeOrgId: string;
}) {
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });
  useEffect(() => {
    const offs = [
      ...boards.map((b) =>
        registerCommand({
          id: `board.go.${b.id}`,
          title: `Go to board: ${b.name}`,
          permission: ["board", "read"],
          run: () => routerRef.current.push(`/boards/${b.id}`),
        }),
      ),
      ...orgs
        .filter((o) => o.id !== activeOrgId)
        .map((o) =>
          registerCommand({
            id: `org.switch.${o.id}`,
            title: `Switch organization: ${o.name}`,
            permission: null,
            run: async () => {
              const res = await setActiveOrg({ organizationId: o.id });
              if (res.ok) {
                routerRef.current.push("/boards");
                routerRef.current.refresh();
              }
            },
          }),
        ),
    ];
    return () => offs.forEach((off) => off());
  }, [boards, orgs, activeOrgId]);
  return null;
}
