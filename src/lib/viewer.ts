import { cache } from "react";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

/**
 * The signed-in user of this request, or null. Server components only. Wrapped in React cache() so the root layout
 * (Meta pixel matching) and a members-only article decode the session cookie once per request. A token the jwt
 * callback revoked comes back with an empty id and counts as signed out, as in the dashboard layout.
 */
export const getViewer = cache(async () => {
  const session = await getServerSession(authOptions).catch(() => null);
  return session?.user?.id ? session.user : null;
});
