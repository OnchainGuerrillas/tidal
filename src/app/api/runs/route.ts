import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { db } from "@/lib/db/client";
import { runHistory, workspaces } from "@/lib/db/schema";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import { solanaPublicKeySchema } from "@/lib/security/validation";

export const runtime = "nodejs";

const MAX_RUN_BODY_BYTES = 128 * 1024;
const MAX_PG_INT = 2_147_483_647;

const RecordRunSchema = z.object({
  workspaceId: z.string().uuid(),
  graphVersion: z.number().int().nonnegative().max(MAX_PG_INT),
  walletAddress: solanaPublicKeySchema,
  status: z.enum(["success", "partial", "failed"]),
  txSignatures: z.array(z.string().min(32).max(128)).max(50).default([]),
  events: z.array(z.unknown()).max(500).default([]),
  failureNodeId: z.string().max(128).nullable().optional(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable().optional(),
});

export async function POST(req: Request) {
  const auth = await authenticateRequest(req, "api:runs:POST");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.runsWrite);
  if (!rl.allowed) return rateLimitResponse(rl);

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return jsonError(400, "Failed to read request body");
  }
  if (Buffer.byteLength(rawBody, "utf8") > MAX_RUN_BODY_BYTES) {
    return jsonError(413, "run payload exceeds 128 KB limit");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonError(400, "request body must be valid JSON");
  }

  const parsed = RecordRunSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return jsonError(400, "invalid body", { issues: parsed.error.issues });
  }

  const startedAt = new Date(parsed.data.startedAt);
  const completedAt = parsed.data.completedAt
    ? new Date(parsed.data.completedAt)
    : null;
  if (completedAt && completedAt.getTime() < startedAt.getTime()) {
    return jsonError(400, "completedAt must not precede startedAt");
  }

  try {
    const [owned] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(
        and(
          eq(workspaces.id, parsed.data.workspaceId),
          eq(workspaces.userId, auth.user.id),
        ),
      );
    if (!owned) {
      return jsonError(404, "not found");
    }

    const runTimestamp = completedAt ?? startedAt;
    const [insertedRows] = await db.batch([
      db
        .insert(runHistory)
        .values({
          workspaceId: parsed.data.workspaceId,
          graphVersion: parsed.data.graphVersion,
          walletAddress: parsed.data.walletAddress,
          status: parsed.data.status,
          txSignatures: parsed.data.txSignatures,
          eventsJson: parsed.data.events,
          failureNodeId: parsed.data.failureNodeId ?? null,
          startedAt,
          completedAt,
        })
        .returning(),
      db
        .update(workspaces)
        .set({
          lastRunAt: sql`GREATEST(COALESCE(${workspaces.lastRunAt}, ${runTimestamp}), ${runTimestamp})`,
          updatedAt: sql`now()`,
        })
        .where(eq(workspaces.id, parsed.data.workspaceId)),
    ]);

    return NextResponse.json(
      { run: insertedRows[0] },
      { status: 201, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:runs:POST", err);
    return jsonError(500, "Failed to record run");
  }
}
