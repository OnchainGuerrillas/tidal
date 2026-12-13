import "server-only";

import { blazeStakeAdapter } from "./blaze";
import { blazeSolUnstakeAdapter } from "./blaze-unstake";
import { jitoStakeAdapter } from "./jito";
import { jitoSolUnstakeAdapter } from "./jito-unstake";
import { jupiterLendUsdcSupplyAdapter } from "./jupiter-lend";
import { jupiterLendUsdcWithdrawAdapter } from "./jupiter-lend-withdraw";
import { jupiterSolUsdcSwapAdapter } from "./jupiter-swap";
import { kaminoUsdcSupplyAdapter } from "./kamino";
import { kaminoSupplyAndBorrowAdapter } from "./kamino-borrow";
import { kaminoLeverageLoopAdapter } from "./kamino-leverage-loop";
import { kaminoRepayAndWithdrawAdapter } from "./kamino-repay-withdraw";
import { kaminoUsdcWithdrawAdapter } from "./kamino-withdraw";
import { registerAdapter } from "./registry";
import { sanctumInfStakeAdapter } from "./sanctum-inf";
import { sanctumLstRotateAdapter } from "./sanctum-lst-rotate";

let registered = false;

export function registerAllAdapters(): void {
  if (registered) return;
  registerAdapter(jitoStakeAdapter);
  registerAdapter(jitoSolUnstakeAdapter);
  registerAdapter(blazeStakeAdapter);
  registerAdapter(blazeSolUnstakeAdapter);
  registerAdapter(sanctumInfStakeAdapter);
  registerAdapter(sanctumLstRotateAdapter);
  registerAdapter(kaminoUsdcSupplyAdapter);
  registerAdapter(kaminoUsdcWithdrawAdapter);
  registerAdapter(jupiterLendUsdcSupplyAdapter);
  registerAdapter(jupiterLendUsdcWithdrawAdapter);
  registerAdapter(kaminoSupplyAndBorrowAdapter);
  registerAdapter(kaminoRepayAndWithdrawAdapter);
  registerAdapter(kaminoLeverageLoopAdapter);
  registerAdapter(jupiterSolUsdcSwapAdapter);
  registered = true;
}
