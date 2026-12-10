import { NextResponse } from "next/server";

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/([?&](?:api[-_]?key|key|token|secret)=)[^&\s"'`]+/gi, "$1[REDACTED]"],
  [/(Bearer\s+)[A-Za-z0-9._-]+/gi, "$1[REDACTED]"],
  [/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, "$1[REDACTED]$2"],
  [/(sk-ant-[A-Za-z0-9_-]+)/g, "[REDACTED_ANTHROPIC_KEY]"],
];

/** Scrubs API keys, bearer tokens, and database passwords from log/error strings. */
export function redactSecrets(input: string): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function logServerError(context: string, err: unknown): void {
  const raw =
    err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error(`[tidal:${context}] ${redactSecrets(raw)}`);
}

export function jsonError(
  status: number,
  error: string,
  extra?: Record<string, unknown>,
): NextResponse {
  return NextResponse.json(
    { error, ...(extra ?? {}) },
    {
      status,
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
