import { and, desc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { db } from "@/lib/db/client";
import { workspaceGraphs, workspaces } from "@/lib/db/schema";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";

export const runtime = "nodejs";

const MAX_GRAPH_BODY_BYTES = 256 * 1024;
const UuidSchema = z.string().uuid();

const SaveGraphSchema = z.object({
  nodes: z.array(z.unknown()).max(200),
  edges: z.array(z.unknown()).max(400),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const RenameWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

type RouteContext = { params: Promise<{ id: string }> };

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === "23505" || rec.cause?.code === "23505";
}

async function loadOwnedWorkspace(workspaceId: string, userId: string) {
  const [row] = await db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.userId, userId)));
  return row ?? null;
}

export async function GET(req: Request, ctx: RouteContext) {
  const auth = await authenticateRequest(req, "api:workspaces:id:GET");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  if (!UuidSchema.safeParse(id).success) {
    return jsonError(400, "workspace id must be a valid UUID");
  }

  try {
    const workspace = await loadOwnedWorkspace(id, auth.user.id);
    if (!workspace) {
      return jsonError(404, "not found");
    }

    const [latestGraph] = await db
      .select()
      .from(workspaceGraphs)
      .where(eq(workspaceGraphs.workspaceId, id))
      .orderBy(desc(workspaceGraphs.version))
      .limit(1);

    return NextResponse.json(
      { workspace, graph: latestGraph ?? null },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:workspaces:id:GET", err);
    return jsonError(500, "Failed to load workspace");
  }
}

export async function PUT(req: Request, ctx: RouteContext) {
  const auth = await authenticateRequest(req, "api:workspaces:id:PUT");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.workspacesWrite);
  if (!rl.allowed) return rateLimitResponse(rl);

  const { id } = await ctx.params;
  if (!UuidSchema.safeParse(id).success) {
    return jsonError(400, "workspace id must be a valid UUID");
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return jsonError(400, "Failed to read request body");
  }
  if (Buffer.byteLength(rawBody, "utf8") > MAX_GRAPH_BODY_BYTES) {
    return jsonError(413, "graph payload exceeds 256 KB limit");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonError(400, "request body must be valid JSON");
  }

  const parsed = SaveGraphSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return jsonError(400, "invalid body", { issues: parsed.error.issues });
  }

  try {
    const workspace = await loadOwnedWorkspace(id, auth.user.id);
    if (!workspace) {
      return jsonError(404, "not found");
    }

    // Retry loop handles concurrent saves racing on (workspace_id, version)
    // and batches the graph insert with workspaces.updated_at atomically.
    for (let attempt = 0; attempt < 3; attempt++) {
      const [latest] = await db
        .select({ version: workspaceGraphs.version })
        .from(workspaceGraphs)
        .where(eq(workspaceGraphs.workspaceId, id))
        .orderBy(desc(workspaceGraphs.version))
        .limit(1);

      const nextVersion = (latest?.version ?? 0) + 1;

      try {
        const [insertedRows] = await db.batch([
          db
            .insert(workspaceGraphs)
            .values({
              workspaceId: id,
              version: nextVersion,
              nodesJson: parsed.data.nodes,
              edgesJson: parsed.data.edges,
              metadataJson: parsed.data.metadata ?? null,
            })
            .returning(),
          db
            .update(workspaces)
            .set({ updatedAt: sql`now()` })
            .where(eq(workspaces.id, id)),
        ]);

        const graph = insertedRows[0];
        return NextResponse.json(
          { graph },
          { status: 201, headers: { "Cache-Control": "private, no-store" } },
        );
      } catch (err) {
        if (isUniqueViolation(err) && attempt < 2) {
          continue;
        }
        throw err;
      }
    }

    return jsonError(409, "Concurrent graph save conflict; please retry");
  } catch (err) {
    logServerError("api:workspaces:id:PUT", err);
    return jsonError(500, "Failed to save workspace graph");
  }
}

export async function PATCH(req: Request, ctx: RouteContext) {
  const auth = await authenticateRequest(req, "api:workspaces:id:PATCH");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.workspacesWrite);
  if (!rl.allowed) return rateLimitResponse(rl);

  const { id } = await ctx.params;
  if (!UuidSchema.safeParse(id).success) {
    return jsonError(400, "workspace id must be a valid UUID");
  }

  const body = await req.json().catch(() => null);
  const parsed = RenameWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "invalid body", { issues: parsed.error.issues });
  }

  try {
    const [updated] = await db
      .update(workspaces)
      .set({ name: parsed.data.name, updatedAt: sql`now()` })
      .where(and(eq(workspaces.id, id), eq(workspaces.userId, auth.user.id)))
      .returning();

    if (!updated) {
      return jsonError(404, "not found");
    }

    return NextResponse.json(
      { workspace: updated },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:workspaces:id:PATCH", err);
    return jsonError(500, "Failed to rename workspace");
  }
}

export async function DELETE(req: Request, ctx: RouteContext) {
  const auth = await authenticateRequest(req, "api:workspaces:id:DELETE");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.workspacesWrite);
  if (!rl.allowed) return rateLimitResponse(rl);

  const { id } = await ctx.params;
  if (!UuidSchema.safeParse(id).success) {
    return jsonError(400, "workspace id must be a valid UUID");
  }

  try {
    const [deleted] = await db
      .delete(workspaces)
      .where(and(eq(workspaces.id, id), eq(workspaces.userId, auth.user.id)))
      .returning({ id: workspaces.id, slug: workspaces.slug });

    if (!deleted) {
      return jsonError(404, "not found");
    }

    return NextResponse.json(
      { deleted },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:workspaces:id:DELETE", err);
    return jsonError(500, "Failed to delete workspace");
  }
}
