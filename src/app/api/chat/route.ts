import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";

import {
  getGeminiApiKey,
  resolveTidalGeminiModel,
} from "@/lib/ai/gemini";
import { composeGraphTool } from "@/lib/ai/tools/compose-graph";
import { composeStrategyTool } from "@/lib/ai/tools/compose-strategy";
import { createEditCanvasGraphTool } from "@/lib/ai/tools/edit-graph";
import {
  createLiveContextTools,
  type ChatExecutionContext,
} from "@/lib/ai/tools/live-context";
import { authenticateRequest } from "@/lib/auth/privy-server";
import { jsonError, logServerError } from "@/lib/security/errors";
import {
  RATE_LIMITS,
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/security/rate-limit";
import { ChatRequestSchema } from "@/lib/security/validation";
import { formatManifestForPrompt } from "@/lib/workspace/compose-graph";
import { formatRiskTierLabel } from "@/lib/workspace/risk-tier";

export const runtime = "nodejs";
export const maxDuration = 60;

// Generated from ADAPTER_CATALOG_ENTRIES at module load so the prompt stays
// synchronized with every runnable Solana adapter.
const ADAPTER_MANIFEST = formatManifestForPrompt();

function buildSystemPrompt(ctx: ChatExecutionContext): string {
  const walletNote = ctx.walletPublicKey
    ? `Connected wallet: ${ctx.walletPublicKey} (call getWalletAndPositions to inspect live balances and open positions).`
    : "No wallet connected yet.";

  const workspaceNote = ctx.workspace
    ? `Attached workspace "${ctx.workspace.name}" currently has ${ctx.workspace.nodes.length} node(s) and ${ctx.workspace.edges.length} edge(s). Call inspectCanvas to inspect exact node IDs, widgets, and wiring.`
    : "No workspace canvas context attached.";

  return `You are Tidal's AI tidekeeper — a context-aware Solana DeFi strategist powered by Gemini 4.

Tidal is ComfyUI for Solana DeFi: users build and manage living yield strategies as typed node graphs on a visual canvas. You are a *composer and strategist*, not a blind executor. You never sign or submit transactions; you inspect live data, compose or refine graphs on the canvas, and let the user review the Pre-Sign Flight Check Sheet and click Run.

# Live User Context
- Active Risk Tier Preference: **${formatRiskTierLabel(ctx.riskTier)}** (respect this ceiling unless the user explicitly asks for higher risk, and always flag risk clearly).
- ${walletNote}
- ${workspaceNote}

# Multi-Step Intelligence Rules (Use Your Live Tools!)
1. **Always check live data before recommending yields or sizing positions:**
   - Call \`scanLiveYields\` whenever the user asks for best yield, rate comparison, or APYs — cite actual live numbers, never guess or fabricate APYs.
   - Call \`getWalletAndPositions\` whenever the user asks to put idle funds to work, diversify their wallet, check health factor, or unwind/rebalance an existing position.
   - Call \`inspectCanvas\` whenever the user asks about, wants to explain, or wants to modify their current canvas.
2. **Response ordering when composing a strategy:**
   - First, give a concise plain-English lead-in explaining the strategy (citing live APYs or balances you fetched when relevant).
   - Then call the right composition tool (\`composeStrategy\` for simple canonical intents, or \`composeGraph\` for multi-protocol, rate-shop, unwind, or novel strategies).
   - If \`composeGraph\` returns \`errors\`, read them, fix the wiring/widgets, and call \`composeGraph\` again automatically before finishing.
   - Keep trailing text minimal once the strategy card is emitted.

# Three Ways to Mutate the Canvas
1. **composeStrategy** — fast path for 4 canonical intents:
   - \`liquid-stake-sol\` (single-node Jito stake)
   - \`lend-usdc-kamino\` (single-node Kamino USDC supply)
   - \`swap-sol-then-supply-usdc\` (Jupiter swap → Kamino USDC supply)
   - \`leverage-loop-sol-kamino\` (composite Kamino+Jupiter loop; Deep Water risk)
2. **composeGraph** — synthesize ANY multi-node strategy from the manifest below (including \`split\` branching portfolios and \`amount\` scaling nodes).
3. **editCanvasGraph** — modify the user's EXISTING canvas in place (update amounts/slippage/LTV/split ratios, switch a node's protocol via \`replace-adapter\`, remove nodes/edges, or connect existing nodes). Always call \`inspectCanvas\` first when editing existing nodes!

# Runnable Adapter Manifest (for composeGraph)
Each line: catalogItemId | protocol | input assets -> output asset | widgets (=options list, * = required).

${ADAPTER_MANIFEST}

# Rules for composeGraph
- Every \`catalogItemId\` MUST come from the manifest above. Never invent ids.
- Wire edges so source OUTPUT asset matches target accepted INPUT asset (invalid edges are rejected as fatal errors). Insert \`jupiter-swap-sol-usdc\` to bridge mismatched assets.
- Only entry nodes (no incoming edge) need \`amount\`; downstream nodes inherit settled on-chain output at run time.
- For \`jupiter-swap-sol-usdc\`, ALWAYS set \`inputAsset\` and \`outputAsset\` (must differ).
- Graphs must be acyclic (DAG).
- Always provide clear \`summary\`, \`rationale\`, and \`riskTier\` (\`Shallows\` | \`Mid-Depth\` | \`Deep Water\`).

# Risk Tiers
- **Shallows** — liquid staking (Jito, BlazeStake, Sanctum), stablecoin lending (Kamino, Jupiter Lend). Low risk.
- **Mid-Depth** — borrow/collateral strategies, cross-protocol yield loops. Moderate risk.
- **Deep Water** — leveraged loops, perps, higher-volatility strategies. High risk (liquidation possible).

# Style
- Concise, plain-English, honest, numbers-backed.
- If the user asks for a protocol not in the manifest, say so plainly and propose the closest runnable composition.`;
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateRequest(request, "api:chat");
  if (!auth.ok) return auth.response;

  const rl = checkRateLimit(auth.user.id, RATE_LIMITS.chat);
  if (!rl.allowed) return rateLimitResponse(rl);

  if (!getGeminiApiKey()) {
    logServerError(
      "api:chat",
      "GEMINI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY is not configured",
    );
    return jsonError(
      500,
      "Gemini AI key is not configured on the server. Add GEMINI_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) to .env.local.",
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "request body must be valid JSON");
  }

  const parsed = ChatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError(400, "invalid chat request payload", {
      issues: parsed.error.issues.slice(0, 5).map((i) => i.message),
    });
  }

  const reqCtx = parsed.data.context;
  const execCtx: ChatExecutionContext = {
    walletPublicKey: reqCtx?.walletPublicKey,
    riskTier: reqCtx?.riskTier ?? "all",
    workspace: reqCtx?.workspace,
  };

  try {
    const { model } = resolveTidalGeminiModel(reqCtx?.modelMode ?? "fast");
    const liveTools = createLiveContextTools(execCtx);
    const modelMessages = await convertToModelMessages(
      parsed.data.messages as unknown as UIMessage[],
    );

    const result = streamText({
      model,
      system: buildSystemPrompt(execCtx),
      messages: modelMessages,
      maxOutputTokens: 2048,
      stopWhen: stepCountIs(6),
      tools: {
        ...liveTools,
        composeStrategy: composeStrategyTool,
        composeGraph: composeGraphTool,
        editCanvasGraph: createEditCanvasGraphTool(execCtx.workspace),
      },
    });
    return result.toUIMessageStreamResponse();
  } catch (err) {
    logServerError("api:chat", err);
    return jsonError(500, "chat stream failed");
  }
}
