import { desc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  authenticateRequest,
  ensurePrimaryWallet,
} from "@/lib/auth/privy-server";
import { db } from "@/lib/db/client";
import { runHistory, users, workspaces } from "@/lib/db/schema";
import { jsonError, logServerError } from "@/lib/security/errors";

export const runtime = "nodejs";

const RECENT_RUNS_LIMIT = 5;

export async function GET(req: Request) {
  const auth = await authenticateRequest(req, "api:me:GET");
  if (!auth.ok) return auth.response;
  const { user } = auth;

  try {
    const snapshot = await ensurePrimaryWallet(user);

    const [userWorkspaces, recentRuns] = await Promise.all([
      db
        .select({
          id: workspaces.id,
          slug: workspaces.slug,
          name: workspaces.name,
          createdAt: workspaces.createdAt,
          updatedAt: workspaces.updatedAt,
          lastRunAt: workspaces.lastRunAt,
        })
        .from(workspaces)
        .where(eq(workspaces.userId, user.id))
        .orderBy(desc(workspaces.updatedAt)),
      db
        .select({
          id: runHistory.id,
          workspaceId: runHistory.workspaceId,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
          status: runHistory.status,
          txSignatures: runHistory.txSignatures,
          startedAt: runHistory.startedAt,
          completedAt: runHistory.completedAt,
        })
        .from(runHistory)
        .innerJoin(workspaces, eq(workspaces.id, runHistory.workspaceId))
        .where(eq(workspaces.userId, user.id))
        .orderBy(desc(runHistory.startedAt))
        .limit(RECENT_RUNS_LIMIT),
    ]);

    return NextResponse.json(
      {
        user: {
          id: user.id,
          privyUserId: user.privyUserId,
          displayName: user.displayName,
          primaryWalletAddress: snapshot.primaryWalletAddress,
          email: snapshot.email,
          createdAt: user.createdAt,
        },
        linkedAccounts: snapshot.linkedAccounts,
        workspaces: userWorkspaces,
        recentRuns,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:me:GET", err);
    return jsonError(500, "Failed to load user profile");
  }
}

const PatchSchema = z.object({
  displayName: z.string().trim().min(1).max(60).nullable(),
});

export async function PATCH(req: Request) {
  const auth = await authenticateRequest(req, "api:me:PATCH");
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const body = await req.json().catch(() => null);
  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "invalid body", { issues: parsed.error.issues });
  }

  try {
    const [updated] = await db
      .update(users)
      .set({
        displayName: parsed.data.displayName,
        updatedAt: sql`now()`,
      })
      .where(eq(users.id, user.id))
      .returning();

    return NextResponse.json(
      {
        user: {
          id: updated.id,
          displayName: updated.displayName,
        },
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:me:PATCH", err);
    return jsonError(500, "Failed to update profile");
  }
}
