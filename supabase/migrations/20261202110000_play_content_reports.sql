-- Current version is mirrored by shared/play-policy.ts.
CREATE TABLE public.play_terms_acceptances (
  user_id uuid NOT NULL REFERENCES public.app_accounts(id) ON DELETE CASCADE,
  version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, version)
);
ALTER TABLE public.play_terms_acceptances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.play_terms_acceptances FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.has_play_terms(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.play_terms_acceptances WHERE user_id = p_user AND version = '2026-12-02');
$$;
REVOKE ALL ON FUNCTION public.has_play_terms(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_play_terms(uuid) TO service_role;

CREATE FUNCTION public.my_play_terms() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.has_play_terms(public.current_app_user_id());
$$;
REVOKE ALL ON FUNCTION public.my_play_terms() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_play_terms() TO authenticated;

CREATE FUNCTION public.accept_play_terms(p_version text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p_user uuid := public.current_app_user_id();
BEGIN
  IF p_user IS NULL OR p_version IS DISTINCT FROM '2026-12-02' THEN RETURN false; END IF;
  INSERT INTO public.play_terms_acceptances (user_id, version) VALUES (p_user, p_version)
    ON CONFLICT DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.accept_play_terms(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_play_terms(text) TO authenticated;

CREATE TABLE public.play_content_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid REFERENCES public.app_accounts(id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('assistant', 'trip_share', 'racing_share')),
  target_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('sexual', 'violence', 'hate', 'harassment', 'privacy', 'spam', 'other')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.app_accounts(id) ON DELETE SET NULL,
  CHECK (target_kind <> 'assistant' OR reporter_id IS NOT NULL)
);
ALTER TABLE public.play_content_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.play_content_reports FROM PUBLIC, anon, authenticated;
CREATE UNIQUE INDEX play_content_reports_open_account
  ON public.play_content_reports (reporter_id, target_kind, target_id) WHERE status = 'open' AND reporter_id IS NOT NULL;
CREATE UNIQUE INDEX play_content_reports_open_guest
  ON public.play_content_reports (target_kind, target_id, reason) WHERE status = 'open' AND reporter_id IS NULL;
CREATE INDEX play_content_reports_disabled_share ON public.play_content_reports (target_id)
  WHERE target_kind = 'trip_share' AND status = 'actioned';
CREATE INDEX play_content_reports_queue ON public.play_content_reports (created_at, id) WHERE status = 'open';

-- Trip links are written through the generic data adapter. Private attachment uploads remain available.
-- Guard inserts at the database as well, including any future write path.
CREATE FUNCTION public.require_play_terms_for_trip_content() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.session_id = OLD.session_id AND NEW.user_id = OLD.user_id
      AND NEW.expires_at IS NOT NULL AND NEW.expires_at <= now() THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.play_content_reports
      WHERE target_kind = 'trip_share' AND target_id = NEW.id AND status = 'actioned') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'share_disabled';
  END IF;
  IF NOT public.has_play_terms(NEW.user_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'terms_acceptance_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.require_play_terms_for_trip_content() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER zz_require_play_terms_for_trip_share
  BEFORE INSERT OR UPDATE OF id, session_id, user_id, expires_at ON public.shared_reports
  FOR EACH ROW EXECUTE FUNCTION public.require_play_terms_for_trip_content();

-- Allow automatic creation of a private placeholder for accounts recording simulator laps.
CREATE FUNCTION public.guard_play_sim_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.has_play_terms(NEW.user_id) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.visibility := 'private';
  ELSIF NEW.visibility <> 'private' AND (
    NEW.handle IS DISTINCT FROM OLD.handle OR NEW.display_name IS DISTINCT FROM OLD.display_name
      OR NEW.visibility IS DISTINCT FROM OLD.visibility) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'terms_acceptance_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_play_sim_profile() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER require_play_terms_for_sim_profile
  BEFORE INSERT OR UPDATE OF handle, display_name, visibility ON public.sim_profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_play_sim_profile();

CREATE FUNCTION public.guard_play_sim_share() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.has_play_terms(NEW.created_by) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'terms_acceptance_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_play_sim_share() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER require_play_terms_for_sim_share BEFORE INSERT ON public.sim_shares
  FOR EACH ROW EXECUTE FUNCTION public.guard_play_sim_share();
