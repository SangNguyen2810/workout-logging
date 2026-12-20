-- Partial, case-insensitive exercise name search (ILIKE '%…%') on the shared exercise list.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "exercises_normalized_name_trgm_idx" ON "exercises" USING gin ("normalized_name" gin_trgm_ops);--> statement-breakpoint
-- Personal records over a time range: every column the PR queries read is in the index,
-- so they are index-only scans over one user's sets for one exercise.
CREATE INDEX "workout_sets_pr_idx" ON "workout_sets" USING btree ("user_id","exercise_id","performed_at")
  INCLUDE ("weight_kg","volume_kg","e1rm_kg","reps","weight","unit","id");
