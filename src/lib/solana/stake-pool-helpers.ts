import "server-only";

import {
  STAKE_POOL_PROGRAM_ID,
  StakePoolInstruction,
  getStakePoolAccount,
  type StakePool,
} from "@solana/spl-stake-pool";
import {
  PublicKey,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";

import { logServerError } from "@/lib/security/errors";
import { createTtlCache } from "@/lib/security/ttl-cache";

const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

const stakePoolCache = createTtlCache<StakePool>(30_000, 8);
const liveLstApyCache = createTtlCache<number>(300_000, 8);

function getAssociatedTokenAddress(mint: PublicKey, owner: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return ata;
}

function findWithdrawAuthority(stakePoolAddress: PublicKey): PublicKey {
  const [authority] = PublicKey.findProgramAddressSync(
    [stakePoolAddress.toBuffer(), Buffer.from("withdraw")],
    STAKE_POOL_PROGRAM_ID,
  );
  return authority;
}

export async function loadStakePoolCached(
  connection: Connection,
  stakePoolAddress: PublicKey,
): Promise<StakePool> {
  return stakePoolCache.getOrLoad(stakePoolAddress.toBase58(), async () => {
    const account = await getStakePoolAccount(connection, stakePoolAddress);
    return account.account.data;
  });
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (value && typeof value === "object" && "toString" in value) {
    return BigInt(value.toString());
  }
  return 0n;
}

/**
 * Exact integer quote for LST tokens minted when depositing `solLamports`
 * into an SPL stake pool (accounting for pool exchange rate and deposit fee).
 * Fixes the inverted 1:1 lamports upper-bound bug.
 */
export function estimateLstOutForSol(
  pool: StakePool,
  solLamports: bigint,
): bigint {
  const totalLamports = toBigInt(pool.totalLamports);
  const poolTokenSupply = toBigInt(pool.poolTokenSupply);
  if (totalLamports <= 0n || poolTokenSupply <= 0n) {
    return solLamports;
  }
  const grossLst = (solLamports * poolTokenSupply) / totalLamports;
  const feeNum = toBigInt(pool.solDepositFee?.numerator ?? 0);
  const feeDen = toBigInt(pool.solDepositFee?.denominator ?? 0);
  const fee = feeDen > 0n && feeNum > 0n ? (grossLst * feeNum) / feeDen : 0n;
  const net = grossLst - fee;
  return net > 0n ? net : 0n;
}

/**
 * Exact integer quote for SOL lamports returned when burning `lstBaseUnits`
 * via SPL stake pool instant withdrawal (accounting for exchange rate & fee).
 */
export function estimateSolOutForLst(
  pool: StakePool,
  lstBaseUnits: bigint,
): bigint {
  const totalLamports = toBigInt(pool.totalLamports);
  const poolTokenSupply = toBigInt(pool.poolTokenSupply);
  if (totalLamports <= 0n || poolTokenSupply <= 0n) {
    return lstBaseUnits;
  }
  const feeNum = toBigInt(pool.solWithdrawalFee?.numerator ?? 0);
  const feeDen = toBigInt(pool.solWithdrawalFee?.denominator ?? 0);
  const feeLst =
    feeDen > 0n && feeNum > 0n ? (lstBaseUnits * feeNum) / feeDen : 0n;
  const netLst = lstBaseUnits - feeLst;
  if (netLst <= 0n) return 0n;
  return (netLst * totalLamports) / poolTokenSupply;
}

/**
 * Constructs a single-signer `StakePoolInstruction.withdrawSol` using exact
 * integer `poolTokens` base units and the owner's wallet directly as
 * `sourceTransferAuthority`.
 *
 * Eliminates TWO bugs in `@solana/spl-stake-pool`'s `withdrawSol` wrapper:
 * 1. IEEE-754 float drift inside `solToLamports(amount)` (e.g. `0.29 * 1e9`).
 * 2. Ephemeral delegate keypair partial-signing that breaks external wallets
 *    (Phantom/Backpack) when they inject Lighthouse or priority fee instructions.
 */
export async function buildSafeWithdrawSolInstruction(params: {
  connection: Connection;
  stakePoolAddress: PublicKey;
  owner: PublicKey;
  lstBaseUnits: bigint;
}): Promise<{ instruction: TransactionInstruction; expectedSolOut: bigint }> {
  const { connection, stakePoolAddress, owner, lstBaseUnits } = params;

  if (lstBaseUnits <= 0n) {
    throw new Error("unstake amount must be greater than zero");
  }
  if (lstBaseUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("unstake amount exceeds JS safe integer range");
  }

  const pool = await loadStakePoolCached(connection, stakePoolAddress);
  const sourcePoolAccount = getAssociatedTokenAddress(pool.poolMint, owner);
  const withdrawAuthority = findWithdrawAuthority(stakePoolAddress);

  const instruction = StakePoolInstruction.withdrawSol({
    stakePool: stakePoolAddress,
    withdrawAuthority,
    reserveStake: pool.reserveStake,
    sourcePoolAccount,
    sourceTransferAuthority: owner,
    destinationSystemAccount: owner,
    managerFeeAccount: pool.managerFeeAccount,
    poolMint: pool.poolMint,
    poolTokens: Number(lstBaseUnits),
  });

  const expectedSolOut = estimateSolOutForLst(pool, lstBaseUnits);
  return { instruction, expectedSolOut };
}

/**
 * Reads live APY for a Solana LST via Sanctum's public APY endpoint (cached 5m),
 * falling back cleanly to `fallbackApy` if unreachable.
 */
export async function fetchLiveLstApy(
  symbol: "JitoSOL" | "bSOL" | "INF" | "mSOL",
  fallbackApy: number,
): Promise<number> {
  return liveLstApyCache.getOrLoad(symbol, async () => {
    try {
      const response = await fetch(
        `https://extra-api.sanctum.so/v1/apy/latest?lst=${encodeURIComponent(symbol)}`,
        {
          method: "GET",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(5_000),
        },
      );
      if (!response.ok) return fallbackApy;
      const body = (await response.json()) as {
        apys?: Record<string, number>;
      };
      const apy = body.apys?.[symbol];
      if (typeof apy === "number" && Number.isFinite(apy) && apy > 0 && apy < 1) {
        return apy;
      }
      return fallbackApy;
    } catch (err) {
      logServerError(`solana:lst-apy:${symbol}`, err);
      return fallbackApy;
    }
  });
}
