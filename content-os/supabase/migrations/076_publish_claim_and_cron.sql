-- 076_publish_claim_and_cron.sql
-- Scheduled posts publish on time: a Supabase Cron job calls the publish
-- route every 5 minutes (GitHub's scheduled workflow runs hours late on
-- free repos; it stays as a backup). Two runs can now overlap, so each due
-- post is claimed by one run first (calendar_entries.publish_claimed_at, a
-- 10-minute lease -- longer than the route's 300s limit) and can never be
-- published twice.
--
-- MANUAL STEP: run this whole file in the Supabase SQL Editor.
-- It needs the Vault secret 'cron_secret' (= Vercel's CRON_SECRET), created
-- for the Autopilot drain. If step 3 errors with "cron_secret not found",
-- create it first (paste the value from Vercel, never into chat):
--   SELECT vault.create_secret('<your CRON_SECRET>', 'cron_secret');

-- 1. The claim lease.
ALTER TABLE public.calendar_entries
  ADD COLUMN IF NOT EXISTS publish_claimed_at TIMESTAMPTZ;

-- 2. Extensions (already on if the Autopilot drain is set up).
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 3. Every 5 minutes. Re-running cron.schedule with the same name replaces the job.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'cron_secret') THEN
    RAISE EXCEPTION 'cron_secret not found in Vault -- create it first (see the header of this file)';
  END IF;
END $$;

SELECT cron.schedule('publish-scheduled', '*/5 * * * *', $$
  SELECT net.http_get(
    url := 'https://www.socioposts.com/api/v1/cron/publish-scheduled',
    headers := jsonb_build_object('Authorization',
      'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret')),
    timeout_milliseconds := 290000
  );
$$);

-- Check it ran (a few minutes later): 200 = the route answered.
--   SELECT created, status_code, timed_out, left(content::text, 200)
--     FROM net._http_response ORDER BY created DESC LIMIT 5;
