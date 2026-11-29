import { getAuth } from "@/server/auth/auth";
import { allowlistedHandler } from "@/server/auth/http-allowlist";

export const dynamic = "force-dynamic";

const handle = allowlistedHandler((req) => getAuth().handler(req));

export const GET = handle;
export const POST = handle;
