import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { authenticateRequest } from "@/lib/auth/privy-server";
import { db } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";

export const runtime = "nodejs";

const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase letters, digits, or hyphens")
    .optional(),
});

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const suffix = randomBytes(4).toString("hex");
  return base ? `${base}-${suffix}` : `workspace-${suffix}`;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === "23505" || rec.cause?.code === "23505";
}

export async function GET(req: Request) {
  const auth = await authenticateRequest(req, "api:workspaces:GET");
  if (!auth.ok) return auth.response;

  try {
    const rows = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.userId, auth.user.id))
      .orderBy(desc(workspaces.updatedAt));

    return NextResponse.json(
      { workspaces: rows },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    logServerError("api:workspaces:GET", err);
    return jsonError(500, "Failed to load workspaces");
  }
}

export async function POST(req: Request) {
  const auth = await authenticateRequest(req, "api:workspaces:POST");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.workspacesWrite);
  if (!rl.allowed) return rateLimitResponse(rl);

  const body = await req.json().catch(() => null);
  const parsed = CreateWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, "invalid body", { issues: parsed.error.issues });
  }

  const explicitSlug = parsed.data.slug;
  const maxAttempts = explicitSlug ? 1 : 3;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const slug = explicitSlug ?? slugify(parsed.data.name);
    try {
      const [row] = await db
        .insert(workspaces)
        .values({ userId: auth.user.id, name: parsed.data.name, slug })
        .returning();

      return NextResponse.json(
        { workspace: row },
        { status: 201, headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        if (explicitSlug) {
          return jsonError(409, `workspace slug "${explicitSlug}" already exists`);
        }
        continue;
      }
      logServerError("api:workspaces:POST", err);
      return jsonError(500, "Failed to create workspace");
    }
  }

  return jsonError(409, "Failed to generate a unique workspace slug");
}
