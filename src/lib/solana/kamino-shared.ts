import "server-only";

import {
  KaminoMarket,
  PROGRAM_ID,
} from "@kamino-finance/klend-sdk";
import { Scope } from "@kamino-finance/scope-sdk";
import { address } from "@solana/kit";
import {
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";

import { createTtlCache } from "@/lib/security/ttl-cache";
import { getSolanaRpc } from "./connection";
import type { ProtocolMetadata } from "./types";

export const USDC_MINT_ADDRESS =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export const SOL_MINT_ADDRESS =
  "So11111111111111111111111111111111111111112";

// Kamino main market (primary USDC/SOL lending market on Solana mainnet).
export const KAMINO_MAIN_MARKET_ADDRESS =
  "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";

// Typical Solana mainnet slot time is ~400-450ms. Kamino uses this to
// annualize accrued interest for APR/APY calculations.
const RECENT_SLOT_DURATION_MS = 450;

export const KAMINO_PROTOCOL_METADATA: ProtocolMetadata = {
  id: "kamino",
  name: "Kamino",
  auditCount: 3,
  tvlUsd: 3_000_000_000,
  ageMonths: 30,
  riskTier: "shallows",
};

// Short-TTL caches with in-flight promise deduplication. Eliminates the 5x
// concurrent KaminoMarket.load() RPC storm on /api/solana/positions/all and
// avoids re-fetching Scope oracle configs on every lending call.
const kaminoMarketCache = createTtlCache<KaminoMarket>(20_000, 4);
const scopeConfigCache = createTtlCache<{
  scope: Scope;
  scopeConfigurations: Awaited<ReturnType<Scope["getAllConfigurations"]>>;
}>(60_000, 2);

export async function loadKaminoMainMarket(): Promise<KaminoMarket> {
  return kaminoMarketCache.getOrLoad(KAMINO_MAIN_MARKET_ADDRESS, async () => {
    const rpc = getSolanaRpc();
    // Kamino's klend-sdk bundles @solana/kit v2; our app uses v6 via Privy's
    // peer dep. Runtime RPC shape is compatible (JSON-RPC is JSON-RPC) but
    // the branded types diverge. The casts here pin types at the SDK
    // boundary so downstream callers don't have to repeat them.
    const market = await KaminoMarket.load(
      rpc as unknown as Parameters<typeof KaminoMarket.load>[0],
      address(KAMINO_MAIN_MARKET_ADDRESS) as unknown as Parameters<
        typeof KaminoMarket.load
      >[1],
      RECENT_SLOT_DURATION_MS,
      PROGRAM_ID,
      true,
    );
    if (!market) {
      throw new Error(
        `Kamino main market not found at ${KAMINO_MAIN_MARKET_ADDRESS}`,
      );
    }
    return market;
  });
}

export async function loadKaminoScopeRefreshConfig() {
  return scopeConfigCache.getOrLoad("mainnet-beta", async () => {
    const rpc = getSolanaRpc();
    const scope = new Scope(
      "mainnet-beta",
      rpc as unknown as ConstructorParameters<typeof Scope>[1],
    );
    const scopeConfigurations = await scope.getAllConfigurations();
    return { scope, scopeConfigurations };
  });
}

export type KitInstruction = {
  programAddress: string;
  accounts?: ReadonlyArray<{ address: string; role: number }>;
  data?: Uint8Array;
};

// @solana/instructions AccountRole is a 2-bit field: bit 0 = writable,
// bit 1 = signer. Using bit math sidesteps the kit v2/v6 enum mismatch.
export function kitIxToWeb3Ix(ix: KitInstruction): TransactionInstruction {
  if (!ix.programAddress) {
    throw new Error("kitIxToWeb3Ix: instruction missing programAddress");
  }
  return new TransactionInstruction({
    programId: new PublicKey(ix.programAddress),
    keys: (ix.accounts ?? []).map((acc) => {
      if (!acc.address) {
        throw new Error("kitIxToWeb3Ix: account metadata missing address (lookup meta unsupported)");
      }
      return {
        pubkey: new PublicKey(acc.address),
        isSigner: (acc.role & 0b10) !== 0,
        isWritable: (acc.role & 0b01) !== 0,
      };
    }),
    data: Buffer.from(ix.data ?? new Uint8Array()),
  });
}
