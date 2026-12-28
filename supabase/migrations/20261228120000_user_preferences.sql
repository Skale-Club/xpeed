-- The person's display choices (units, currency, time zone, language, advanced tools, Real/Virtual),
-- kept on the account so every device, the server and the MCP server read and change the same values.
-- NULL in a column means "not chosen yet": the app keeps its own default or the value it has locally.
-- The browser keeps a local copy (localStorage) and reads and writes its own row through /api/db.
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id          uuid PRIMARY KEY REFERENCES public.app_accounts(id) ON DELETE CASCADE,
  distance_unit    text CHECK (distance_unit IN ('km','mi')),
  volume_unit      text CHECK (volume_unit IN ('L','US gal')),
  consumption_unit text CHECK (consumption_unit IN ('MPG','km/L','L/100km')),
  currency         text CHECK (currency IN ('USD','EUR','BRL')),
  temperature_unit text CHECK (temperature_unit IN ('C','F')),
  timezone         text CHECK (char_length(timezone) BETWEEN 1 AND 64),
  language         text CHECK (language IN ('en','pt-BR','es-ES')),
  advanced_tools   boolean,
  modes            text[] CHECK (modes <@ ARRAY['real','virtual']::text[] AND cardinality(modes) >= 1),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- The server sets updated_at on every write (a client cannot back-date or post-date it):
-- the app compares it to tell a newer row from a stale answer.
CREATE OR REPLACE FUNCTION public.touch_user_preferences_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.touch_user_preferences_updated_at() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_user_preferences_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE INSERT OR UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION public.touch_user_preferences_updated_at();

-- A signed-in person reads, creates and changes only their own row. Nobody deletes it from the
-- browser: it goes with the account (ON DELETE CASCADE).
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_preferences TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_preferences TO service_role;

DROP POLICY IF EXISTS user_preferences_own_select ON public.user_preferences;
CREATE POLICY user_preferences_own_select ON public.user_preferences
  FOR SELECT TO authenticated
  USING (user_id = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS user_preferences_own_insert ON public.user_preferences;
CREATE POLICY user_preferences_own_insert ON public.user_preferences
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT public.current_app_user_id()));

DROP POLICY IF EXISTS user_preferences_own_update ON public.user_preferences;
CREATE POLICY user_preferences_own_update ON public.user_preferences
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT public.current_app_user_id()))
  WITH CHECK (user_id = (SELECT public.current_app_user_id()));
