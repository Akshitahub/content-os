-- MANUAL STEP REQUIRED: run this by hand in the Supabase SQL Editor -- no
-- automated migration runner is wired up in this environment.
--
-- "Notify me" on coming-soon social platforms (components/brands/
-- SocialConnections.tsx, app/api/v1/social/platform-interest): one row per
-- user per platform they asked to hear about. The unique constraint makes a
-- second click a no-op. Until this runs, the Notify me button shows an error.

CREATE TABLE IF NOT EXISTS public.platform_interest (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- facebook | threads | pinterest | linkedin | youtube | twitter
  platform text NOT NULL CHECK (platform IN ('facebook', 'threads', 'pinterest', 'linkedin', 'youtube', 'twitter')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform)
);

ALTER TABLE public.platform_interest ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "users_read_own_platform_interest" ON public.platform_interest;
CREATE POLICY "users_read_own_platform_interest" ON public.platform_interest
  FOR SELECT USING (user_id = auth.uid());
DROP POLICY IF EXISTS "users_add_own_platform_interest" ON public.platform_interest;
CREATE POLICY "users_add_own_platform_interest" ON public.platform_interest
  FOR INSERT WITH CHECK (user_id = auth.uid());
