import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";

import type { PositionSnapshot } from "@/lib/solana/types";

export const MAX_SOLANA_TX_BYTES = 1232;
export const MAX_RPC_BODY_BYTES = 32 * 1024;
export const MAX_U64 = 18_446_744_073_709_551_615n;

/**
 * Strictly allowlisted JSON-RPC read methods permitted through `/api/solana/rpc`.
 * Expensive index scans (`getProgramAccounts`, `getBlock`, `getAssets*`) and
 * raw broadcasts (`sendTransaction` — handled via `/api/solana/submit-transaction`)
 * are intentionally excluded.
 */
export const ALLOWED_RPC_METHODS = new Set<string>([
  "getBalance",
  "getTokenAccountsByOwner",
  "getTokenAccountBalance",
  "getLatestBlockhash",
  "getAccountInfo",
  "getMultipleAccounts",
  "getSlot",
  "getBlockHeight",
  "getFeeForMessage",
  "getSignatureStatuses",
  "simulateTransaction",
  "getMinimumBalanceForRentExemption",
  "getEpochInfo",
  "isBlockhashValid",
]);

/** Validates a base58 Solana public key. */
export function isValidSolanaPublicKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < 32 || value.length > 44) return false;
  try {
    const pk = new PublicKey(value);
    return pk.toBase58() === value;
  } catch {
    return false;
  }
}

export const solanaPublicKeySchema = z
  .string()
  .refine((v) => isValidSolanaPublicKey(v), {
    message: "must be a valid base58 Solana public key",
  });

/**
 * Validates a positive u64 decimal string (1 .. 2^64 - 1).
 * Prevents zero, negative, non-numeric, or huge-digit BigInt DoS strings.
 */
export function parsePositiveU64String(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  if (!/^[1-9]\d{0,19}$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    if (parsed <= 0n || parsed > MAX_U64) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Validates that a value is a plain JSON object (not null, not an Array). */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Strictly validates a base64-encoded Solana VersionedTransaction:
 * - Strict base64 syntax (Node's Buffer.from silently strips garbage)
 * - Decoded byte length within Solana's 1232-byte packet ceiling
 * - Structural deserialization via VersionedTransaction.deserialize
 */
export function decodeSolanaTransactionBase64(
  value: unknown,
): { ok: true; bytes: Uint8Array; tx: VersionedTransaction } | { ok: false; error: string } {
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, error: "transactionBase64 (string) is required" };
  }
  // 1232 bytes base64-encoded is at most 1644 chars.
  if (value.length > 2048) {
    return {
      ok: false,
      error: `transactionBase64 exceeds maximum Solana transaction size (${MAX_SOLANA_TX_BYTES} bytes)`,
    };
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length % 4 !== 0 || !STRICT_BASE64_RE.test(trimmed)) {
    return { ok: false, error: "transactionBase64 is not valid base64" };
  }
  const bytes = Uint8Array.from(Buffer.from(trimmed, "base64"));
  if (bytes.length === 0 || bytes.length > MAX_SOLANA_TX_BYTES) {
    return {
      ok: false,
      error: `decoded transaction size (${bytes.length} bytes) exceeds ${MAX_SOLANA_TX_BYTES}-byte limit`,
    };
  }
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    return { ok: true, bytes, tx };
  } catch {
    return {
      ok: false,
      error: "transactionBase64 is not a valid serialized Solana transaction",
    };
  }
}

export type ValidatedRpcPayload =
  | { ok: true; method: string; serialized: string }
  | { ok: false; status: number; error: string };

/**
 * Validates a single JSON-RPC 2.0 request body for `/api/solana/rpc`.
 * Rejects oversized payloads, batch arrays, invalid JSON, and non-allowlisted methods.
 */
export function validateRpcProxyBody(rawBody: string): ValidatedRpcPayload {
  const byteLength = Buffer.byteLength(rawBody, "utf8");
  if (byteLength === 0) {
    return { ok: false, status: 400, error: "empty request body" };
  }
  if (byteLength > MAX_RPC_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `RPC payload exceeds ${MAX_RPC_BODY_BYTES} byte limit`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, error: "RPC body must be valid JSON" };
  }

  if (Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      error: "JSON-RPC batch requests are not allowed",
    };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, status: 400, error: "RPC body must be a JSON object" };
  }

  const method = parsed.method;
  if (typeof method !== "string" || !ALLOWED_RPC_METHODS.has(method)) {
    return {
      ok: false,
      status: 403,
      error: `RPC method "${typeof method === "string" ? method : "unknown"}" is not permitted`,
    };
  }

  // Re-serialize only standard JSON-RPC 2.0 fields to prevent stray properties.
  const cleanPayload: Record<string, unknown> = {
    jsonrpc: "2.0",
    id: parsed.id ?? 1,
    method,
  };
  if (parsed.params !== undefined) {
    cleanPayload.params = parsed.params;
  }

  return { ok: true, method, serialized: JSON.stringify(cleanPayload) };
}

/** Shared serializer so every positions route safely converts all BigInt fields. */
export function serializePositionSnapshot(position: PositionSnapshot | null) {
  if (!position) return null;
  return {
    ...position,
    rawAmount: position.rawAmount.toString(),
    accruedYield: position.accruedYield
      ? {
          ...position.accruedYield,
          rawAmount: position.accruedYield.rawAmount.toString(),
        }
      : undefined,
    debt: position.debt
      ? {
          ...position.debt,
          rawAmount: position.debt.rawAmount.toString(),
        }
      : undefined,
  };
}

const ChatPartSchema = z
  .object({
    type: z.string().min(1).max(64),
    text: z.string().max(4000).optional(),
  })
  .passthrough()
  .refine(
    (part) => part.type !== "file" && part.type !== "image" && part.type !== "source-document",
    { message: "binary/file attachments are not supported in chat" },
  );

const ChatMessageSchema = z
  .object({
    id: z.string().max(128).optional(),
    role: z.enum(["user", "assistant", "system"]),
    parts: z.array(ChatPartSchema).max(32).optional(),
    content: z.string().max(4000).optional(),
  })
  .passthrough();

const CanvasContextNodeSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.string().min(1).max(32),
  title: z.string().max(120).optional(),
  catalogItemId: z.string().max(64).optional(),
  protocol: z.string().max(64).optional(),
  inputAsset: z.string().max(32).optional(),
  outputAsset: z.string().max(32).optional(),
  widgetValues: z.record(z.string(), z.unknown()).optional(),
  splitA: z.number().optional(),
  splitB: z.number().optional(),
  amountMode: z.string().max(16).optional(),
  value: z.number().optional(),
});

const CanvasContextEdgeSchema = z.object({
  id: z.string().min(1).max(160),
  source: z.string().min(1).max(128),
  sourceHandle: z.string().max(32).nullable().optional(),
  target: z.string().min(1).max(128),
  asset: z.string().max(32).optional(),
});

export const ChatContextSchema = z.object({
  modelMode: z.enum(["fast", "deep"]).optional(),
  walletPublicKey: solanaPublicKeySchema.optional(),
  riskTier: z.enum(["shallows", "mid-depth", "deep-water", "all"]).optional(),
  workspace: z
    .object({
      id: z.string().min(1).max(128),
      name: z.string().max(120),
      nodes: z.array(CanvasContextNodeSchema).max(80),
      edges: z.array(CanvasContextEdgeSchema).max(160),
    })
    .optional(),
});

export const ChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1).max(30),
  context: ChatContextSchema.optional(),
});
