-- MANUAL STEP REQUIRED: run this by hand in the Supabase SQL Editor -- no
-- automated migration runner is wired up in this environment.
--
-- Brand Kit: the logo's size on posts, carousel first / last slides and
-- story openers (small / medium / large). Until this runs, every logo is
-- drawn at medium and the size can't be saved.

ALTER TABLE public.brands
  ADD COLUMN IF NOT EXISTS logo_size text NOT NULL DEFAULT 'medium'
    CHECK (logo_size IN ('small', 'medium', 'large'));
