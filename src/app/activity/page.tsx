import { cookies } from "next/headers";

import { ActivityExplorer } from "@/components/activity-explorer";
import { ActivityTimeline } from "@/components/activity-timeline";
import { AUTH_COOKIE_KEY, verifySessionToken } from "@/lib/auth/session";
import { isSessionRevoked } from "@/lib/auth/session-revocation";
import { ACTIVITY_PAGE_LIMIT } from "@/lib/audit/activity-filters";
import { listAuditEntries } from "@/lib/storage/audit-store";
import type { AuditEntry } from "@/lib/types/domain";

export default async function ActivityPage() {
  // Same source and shape as the dashboard and the settings activity tab:
  // the signed-in user's AuditEntry[] from the audit store.
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(AUTH_COOKIE_KEY)?.value;
  const session = sessionToken ? verifySessionToken(sessionToken) : null;
  // A valid signature is not enough: a logged-out token still verifies, so ask
  // the server's revocation store (the same one requireActiveAuth and
  // /api/auth/session use) before reading anything for this user.
  const active = session && !(await isSessionRevoked(session.sid)) ? session : null;

  let initialEntries: AuditEntry[] = [];
  let initialNextCursor: string | null = null;

  if (active) {
    // Start with one bounded page, and ask for one extra row to know whether a
    // next cursor exists.
    const page = await listAuditEntries(active.userId, undefined, {
      limit: ACTIVITY_PAGE_LIMIT + 1,
      offset: 0,
    });
    const hasMore = page.length > ACTIVITY_PAGE_LIMIT;
    initialEntries = page.slice(0, ACTIVITY_PAGE_LIMIT);
    initialNextCursor = hasMore ? String(ACTIVITY_PAGE_LIMIT) : null;
  }

  return (
    <div className="container mx-auto p-4">
      <h1 className="text-2xl font-bold mb-6">Activity</h1>
      {active ? (
        <ActivityExplorer initialEntries={initialEntries} initialNextCursor={initialNextCursor} />
      ) : (
        <ActivityTimeline entries={[]} />
      )}
    </div>
  );
}
