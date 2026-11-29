import { authGet, authPost } from "@/server/endpoints/system";

export const dynamic = "force-dynamic";

export const GET = authGet.handler;
export const POST = authPost.handler;
