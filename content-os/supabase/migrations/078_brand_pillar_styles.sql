-- MANUAL STEP REQUIRED: run this by hand in the Supabase SQL Editor -- no
-- automated migration runner is wired up in this environment.
--
-- Brand Kit: the post style for each content pillar (lib/design/pillar-styles.ts),
-- e.g. {"product": "clean", "educational": "bold"}. Unset pillars use the
-- defaults. Until this runs, every pillar uses its default style and the
-- choices can't be saved.

ALTER TABLE public.brands
  ADD COLUMN IF NOT EXISTS pillar_styles jsonb NOT NULL DEFAULT '{}'::jsonb;
