-- Even a private driver's custom profile text can appear to other drivers through social features.
-- A generated, private placeholder still lets Companion recording and private analysis start immediately.
CREATE OR REPLACE FUNCTION public.guard_play_sim_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.has_play_terms(NEW.user_id) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.visibility := 'private';
  ELSIF NEW.handle IS DISTINCT FROM OLD.handle
      OR NEW.display_name IS DISTINCT FROM OLD.display_name
      OR (NEW.visibility IS DISTINCT FROM OLD.visibility AND NEW.visibility <> 'private') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'terms_acceptance_required';
  END IF;
  RETURN NEW;
END $$;

-- A new pending row publishes an identity to the recipient's inbox. Declining,
-- removing or blocking a driver and handling existing requests remain available.
CREATE FUNCTION public.guard_play_friend_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.has_play_terms(NEW.requested_by) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'terms_acceptance_required';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_play_friend_request() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER require_play_terms_for_friend_request
  BEFORE INSERT ON public.sim_friendships FOR EACH ROW WHEN (NEW.status = 'pending')
  EXECUTE FUNCTION public.guard_play_friend_request();
