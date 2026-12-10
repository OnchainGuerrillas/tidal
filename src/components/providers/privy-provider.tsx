"use client";

import { useMemo } from "react";

import { PrivyProvider as PrivyProviderBase } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import {
  createSolanaRpcFromTransport,
  createSolanaRpcSubscriptions,
  type RpcTransport,
} from "@solana/kit";

import { getTidalAccessToken } from "@/hooks/get-tidal-access-token";
import { isDesignMode } from "@/lib/app-mode";

const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID;

const RPC_PROXY_PATH = "/api/solana/rpc";
const PUBLIC_SOLANA_WS = "wss://api.mainnet-beta.solana.com";

function createAuthedSolanaRpcTransport(url: string): RpcTransport {
  return async <TResponse,>(config: {
    payload: unknown;
    signal?: AbortSignal;
  }): Promise<TResponse> => {
    const token = await getTidalAccessToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(config.payload),
      signal: config.signal,
    });
    if (!response.ok) {
      throw new Error(`Solana RPC proxy HTTP ${response.status.toString()}`);
    }
    return (await response.json()) as TResponse;
  };
}

export function PrivyProvider({ children }: { children: React.ReactNode }) {
  const solanaRpcConfig = useMemo(() => {
    const origin =
      typeof window !== "undefined" ? window.location.origin : "";
    const transport = createAuthedSolanaRpcTransport(`${origin}${RPC_PROXY_PATH}`);
    return {
      rpc: createSolanaRpcFromTransport(transport),
      rpcSubscriptions: createSolanaRpcSubscriptions(PUBLIC_SOLANA_WS),
    };
  }, []);

  if (isDesignMode) {
    return <>{children}</>;
  }

  if (!appId) {
    if (typeof window !== "undefined") {
      console.warn(
        "NEXT_PUBLIC_PRIVY_APP_ID is not set — wallet features are disabled. Set it in .env.local.",
      );
    }
    return <>{children}</>;
  }

  return (
    <PrivyProviderBase
      appId={appId}
      config={{
        loginMethods: ["email", "wallet"],
        appearance: {
          theme: "dark",
          accentColor: "#61B3CF",
          logo: undefined,
        },
        externalWallets: {
          solana: {
            connectors: toSolanaWalletConnectors(),
          },
        },
        embeddedWallets: {
          solana: {
            createOnLogin: "users-without-wallets",
          },
        },
        solana: {
          rpcs: {
            "solana:mainnet": solanaRpcConfig,
          },
        },
      }}
    >
      {children}
    </PrivyProviderBase>
  );
}
