import assert from "node:assert/strict";

import { redactSecrets } from "./errors";
import {
  checkRateLimit,
  resetRateLimitsForTesting,
} from "./rate-limit";
import { createTtlCache } from "./ttl-cache";
import {
  ChatRequestSchema,
  decodeSolanaTransactionBase64,
  isValidSolanaPublicKey,
  parsePositiveU64String,
  serializePositionSnapshot,
  validateRpcProxyBody,
} from "./validation";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(err);
  }
}

await test("isValidSolanaPublicKey accepts valid pubkeys and rejects garbage", () => {
  assert.equal(
    isValidSolanaPublicKey("So11111111111111111111111111111111111111112"),
    true,
  );
  assert.equal(isValidSolanaPublicKey("not-a-pubkey"), false);
  assert.equal(isValidSolanaPublicKey(""), false);
  assert.equal(isValidSolanaPublicKey(12345), false);
});

await test("parsePositiveU64String rejects 0, negatives, non-digits, and >u64", () => {
  assert.equal(parsePositiveU64String("10000000"), 10_000_000n);
  assert.equal(parsePositiveU64String("18446744073709551615"), 18_446_744_073_709_551_615n);
  assert.equal(parsePositiveU64String("0"), null);
  assert.equal(parsePositiveU64String("-5"), null);
  assert.equal(parsePositiveU64String("0123"), null);
  assert.equal(parsePositiveU64String("18446744073709551616"), null);
  assert.equal(parsePositiveU64String("9".repeat(500)), null);
});

await test("validateRpcProxyBody enforces allowlist, blocks batches and oversized bodies", () => {
  const ok = validateRpcProxyBody(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [] }),
  );
  assert.equal(ok.ok, true);

  const blockedMethod = validateRpcProxyBody(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts" }),
  );
  assert.equal(blockedMethod.ok, false);
  if (!blockedMethod.ok) assert.equal(blockedMethod.status, 403);

  const blockedSend = validateRpcProxyBody(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction" }),
  );
  assert.equal(blockedSend.ok, false);

  const blockedBatch = validateRpcProxyBody(
    JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "getBalance" }]),
  );
  assert.equal(blockedBatch.ok, false);
  if (!blockedBatch.ok) assert.equal(blockedBatch.status, 400);

  const oversized = validateRpcProxyBody("x".repeat(40_000));
  assert.equal(oversized.ok, false);
  if (!oversized.ok) assert.equal(oversized.status, 413);
});

await test("decodeSolanaTransactionBase64 rejects malformed base64 and non-tx payloads", () => {
  assert.equal(decodeSolanaTransactionBase64("not!valid!base64").ok, false);
  assert.equal(decodeSolanaTransactionBase64("").ok, false);
  assert.equal(decodeSolanaTransactionBase64("AAAA").ok, false);
  assert.equal(decodeSolanaTransactionBase64("A".repeat(4000)).ok, false);
});

await test("serializePositionSnapshot stringifies rawAmount, accruedYield, and debt BigInts", () => {
  const serialized = serializePositionSnapshot({
    asset: "SOL collateral (Kamino)",
    rawAmount: 20_000_000n,
    displayAmount: "0.0200 SOL",
    accruedYield: { rawAmount: 123n, displayAmount: "0.0001 SOL" },
    debt: { asset: "USDC", rawAmount: 1_500_000n, displayAmount: "1.50 USDC" },
    healthFactor: 1.8,
    lastUpdatedAt: 123456,
  });
  assert.doesNotThrow(() => JSON.stringify(serialized));
  assert.equal(serialized?.rawAmount, "20000000");
  assert.equal(serialized?.debt?.rawAmount, "1500000");
  assert.equal(serialized?.accruedYield?.rawAmount, "123");
});

await test("ChatRequestSchema rejects empty, oversized, or file-attachment payloads", () => {
  assert.equal(
    ChatRequestSchema.safeParse({
      messages: [{ role: "user", parts: [{ type: "text", text: "stake 1 SOL" }] }],
    }).success,
    true,
  );
  assert.equal(ChatRequestSchema.safeParse({ messages: [] }).success, false);
  assert.equal(
    ChatRequestSchema.safeParse({
      messages: [{ role: "user", parts: [{ type: "file", text: "x" }] }],
    }).success,
    false,
  );
  assert.equal(
    ChatRequestSchema.safeParse({
      messages: Array.from({ length: 31 }, () => ({ role: "user", content: "hi" })),
    }).success,
    false,
  );
});

await test("checkRateLimit enforces sliding window and resets after expiry", () => {
  resetRateLimitsForTesting();
  const cfg = { route: "test", limit: 2, windowMs: 1000 };
  assert.equal(checkRateLimit("u1", cfg, 1000).allowed, true);
  assert.equal(checkRateLimit("u1", cfg, 1100).allowed, true);
  const blocked = checkRateLimit("u1", cfg, 1200);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec >= 1, true);
  assert.equal(checkRateLimit("u1", cfg, 2100).allowed, true);
});

await test("createTtlCache deduplicates concurrent in-flight loads", async () => {
  const cache = createTtlCache<number>(1000);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return 42;
  };
  const [a, b, c] = await Promise.all([
    cache.getOrLoad("k", loader),
    cache.getOrLoad("k", loader),
    cache.getOrLoad("k", loader),
  ]);
  assert.equal(a, 42);
  assert.equal(b, 42);
  assert.equal(c, 42);
  assert.equal(calls, 1);
});

await test("redactSecrets scrubs api keys, bearer tokens, and postgres creds", () => {
  const scrubbed = redactSecrets(
    "fetch failed https://mainnet.helius-rpc.com/?api-key=abc12345 Bearer eyJhbGci.123.456 postgres://user:supersecret@host/db",
  );
  assert.equal(scrubbed.includes("abc12345"), false);
  assert.equal(scrubbed.includes("eyJhbGci"), false);
  assert.equal(scrubbed.includes("supersecret"), false);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
