CREATE INDEX IF NOT EXISTS "wallets_user_id_idx" ON "wallets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "workspaces_user_updated_idx" ON "workspaces" USING btree ("user_id", "updated_at" DESC);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "run_history_workspace_started_idx" ON "run_history" USING btree ("workspace_id", "started_at" DESC);--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'run_history_status_check'
  ) THEN
    ALTER TABLE "run_history"
      ADD CONSTRAINT "run_history_status_check"
      CHECK ("status" IN ('success', 'partial', 'failed'));
  END IF;
END $$;
