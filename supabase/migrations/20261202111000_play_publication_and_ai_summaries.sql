-- Give existing laps their original visibility. New rows default to private publication,
-- and only the server trigger may mark an insert eligible after it checks the owner's receipt.
ALTER TABLE public.sim_laps ADD COLUMN social_publication_allowed boolean NOT NULL DEFAULT true;
ALTER TABLE public.sim_laps ALTER COLUMN social_publication_allowed SET DEFAULT false;

CREATE FUNCTION public.set_sim_lap_publication_eligibility() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Serialize with acceptance using the existing per-account simulator ingestion lock.
  PERFORM pg_advisory_xact_lock(hashtextextended('sim:' || NEW.user_id::text, 0));
  NEW.social_publication_allowed := public.has_play_terms(NEW.user_id);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_sim_lap_publication_eligibility() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER set_sim_lap_publication_eligibility
  BEFORE INSERT ON public.sim_laps FOR EACH ROW EXECUTE FUNCTION public.set_sim_lap_publication_eligibility();

CREATE OR REPLACE FUNCTION public.accept_play_terms(p_version text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid := public.current_app_user_id();
BEGIN
  IF v_user IS NULL OR p_version IS DISTINCT FROM '2026-12-02' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sim:' || v_user::text, 0));
  INSERT INTO public.play_terms_acceptances (user_id, version) VALUES (v_user, p_version)
    ON CONFLICT DO NOTHING;
  UPDATE public.sim_laps SET social_publication_allowed = true
    WHERE user_id = v_user AND NOT social_publication_allowed;
  RETURN true;
END $$;

ALTER TABLE public.play_content_reports DROP CONSTRAINT play_content_reports_target_kind_check;
ALTER TABLE public.play_content_reports ADD CONSTRAINT play_content_reports_target_kind_check
  CHECK (target_kind IN ('assistant', 'trip_summary', 'trip_share', 'racing_share'));
ALTER TABLE public.play_content_reports ADD CONSTRAINT play_content_reports_private_target_requires_reporter
  CHECK (target_kind NOT IN ('assistant', 'trip_summary') OR reporter_id IS NOT NULL);



-- Existing public reads also check publication eligibility; owner/private lap queries are unchanged.
CREATE OR REPLACE FUNCTION public.sim_board_laps(p_viewer uuid, p_track uuid, p_car uuid, p_scope text, p_tyre text DEFAULT NULL, p_aids text DEFAULT 'all')
RETURNS TABLE (lap_id uuid, user_id uuid, time_ms integer, started_at timestamptz, tyre_compound text, sector_ms integer[], handle text, display_name text, aids jsonb, aid_class text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.id, l.user_id, l.time_ms, l.started_at, l.tyre_compound, l.sector_ms, p.handle, p.display_name, l.aids, l.aid_class
  FROM public.sim_laps l JOIN public.sim_profiles p ON p.user_id = l.user_id
  WHERE l.track_id = p_track AND l.car_id = p_car AND l.valid AND l.plausible IS TRUE AND NOT l.hidden AND l.time_ms > 0 AND NOT p.hidden
    AND ((p_scope = 'friends' AND l.user_id = p_viewer) OR l.social_publication_allowed)
    AND (p_tyre IS NULL OR l.tyre_compound = p_tyre)
    AND CASE p_aids WHEN 'none' THEN l.aid_class = 'none' WHEN 'no_tc_abs' THEN l.aid_class IN ('none', 'no_tc_abs') ELSE true END
    AND CASE p_scope
      WHEN 'public' THEN p.visibility = 'public' AND NOT EXISTS (
        SELECT 1 FROM public.sim_friendships f WHERE f.user_a = least(p_viewer, l.user_id) AND f.user_b = greatest(p_viewer, l.user_id) AND f.status = 'blocked')
      ELSE l.user_id = p_viewer OR (p.visibility <> 'private' AND EXISTS (
        SELECT 1 FROM public.sim_friendships f WHERE f.user_a = least(p_viewer, l.user_id) AND f.user_b = greatest(p_viewer, l.user_id) AND f.status = 'accepted'))
    END
$$;

CREATE OR REPLACE FUNCTION public.sim_leaderboard_catalog(
  p_viewer uuid, p_kind text, p_game text DEFAULT NULL, p_track uuid DEFAULT NULL, p_car uuid DEFAULT NULL,
  p_after_name text DEFAULT NULL, p_after_id uuid DEFAULT NULL, p_limit integer DEFAULT 51
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH listed AS (
    SELECT CASE WHEN p_kind = 'track' THEN l.track_id ELSE l.car_id END AS item_id, count(*) AS laps
    FROM public.sim_laps l JOIN public.sim_profiles p ON p.user_id = l.user_id
    WHERE l.valid AND l.plausible IS TRUE AND NOT l.hidden AND l.time_ms > 0 AND l.track_id IS NOT NULL AND l.car_id IS NOT NULL
      AND NOT p.hidden AND p.visibility = 'public' AND l.social_publication_allowed
      AND (p_game IS NULL OR l.game = p_game) AND (p_track IS NULL OR l.track_id = p_track) AND (p_car IS NULL OR l.car_id = p_car)
      AND NOT EXISTS (SELECT 1 FROM public.sim_friendships f WHERE f.user_a = least(p_viewer, l.user_id) AND f.user_b = greatest(p_viewer, l.user_id) AND f.status = 'blocked')
    GROUP BY 1
  ), items AS (
    SELECT t.name, t.id, jsonb_build_object('id', t.id, 'game', t.game, 'name', t.name, 'lengthM', t.length_m, 'lapCount', li.laps) AS item
    FROM listed li JOIN public.sim_track_catalog t ON t.id = li.item_id WHERE p_kind = 'track'
    UNION ALL
    SELECT c.name, c.id, jsonb_build_object('id', c.id, 'game', c.game, 'name', c.name, 'brand', c.brand, 'class', c.class, 'lapCount', li.laps)
    FROM listed li JOIN public.sim_car_catalog c ON c.id = li.item_id WHERE p_kind = 'car'
  )
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.name, x.id), '[]'::jsonb) FROM (
    SELECT i.name, i.id, i.item || jsonb_build_object('_n', i.name, '_i', i.id) AS item FROM items i
    WHERE p_after_id IS NULL OR (i.name, i.id) > (p_after_name, p_after_id)
    ORDER BY i.name, i.id LIMIT p_limit) x
$$;

CREATE OR REPLACE FUNCTION public.sim_profile_page(p_viewer uuid, p_handle text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.sim_profiles; f public.sim_friendships; v_relation text; v_best jsonb; v_count integer;
BEGIN
  SELECT * INTO p FROM public.sim_profiles WHERE handle = p_handle;
  IF NOT FOUND OR NOT public.sim_profile_visible_to(p_viewer, p.user_id) THEN RETURN NULL; END IF;
  IF p.user_id = p_viewer THEN v_relation := 'self';
  ELSE
    SELECT * INTO f FROM public.sim_friendships WHERE user_a = least(p_viewer, p.user_id) AND user_b = greatest(p_viewer, p.user_id);
    v_relation := CASE WHEN NOT FOUND THEN 'none' WHEN f.status = 'accepted' THEN 'friend'
      WHEN f.status = 'pending' AND f.requested_by = p_viewer THEN 'requested' WHEN f.status = 'pending' THEN 'incoming' ELSE 'none' END;
  END IF;
  SELECT count(*) INTO v_count FROM (SELECT DISTINCT l.track_id, l.car_id FROM public.sim_laps l
    WHERE l.user_id = p.user_id AND (p_viewer = p.user_id OR l.social_publication_allowed) AND l.valid AND l.plausible IS TRUE AND NOT l.hidden AND l.track_id IS NOT NULL AND l.car_id IS NOT NULL) x;
  SELECT coalesce(jsonb_agg(y.item ORDER BY y.t DESC, y.lap_id DESC), '[]'::jsonb) INTO v_best FROM (
    SELECT * FROM (
      SELECT DISTINCT ON (l.track_id, l.car_id) l.started_at AS t, l.id AS lap_id, jsonb_build_object(
        'lapId', l.id, 'game', l.game, 'track', jsonb_build_object('id', l.track_id, 'name', t.name), 'car', jsonb_build_object('id', l.car_id, 'name', c.name),
        'timeMs', l.time_ms, 'achievedAt', public.sim_iso(l.started_at)) AS item
      FROM public.sim_laps l JOIN public.sim_track_catalog t ON t.id = l.track_id JOIN public.sim_car_catalog c ON c.id = l.car_id
      WHERE l.user_id = p.user_id AND (p_viewer = p.user_id OR l.social_publication_allowed) AND l.valid AND l.plausible IS TRUE AND NOT l.hidden
      ORDER BY l.track_id, l.car_id, l.time_ms, l.started_at, l.id) per
    ORDER BY per.t DESC, per.lap_id DESC LIMIT 5) y;
  RETURN jsonb_build_object(
    'handle', p.handle, 'displayName', p.display_name, 'joinedAt', public.sim_iso(p.created_at), 'isMe', p.user_id = p_viewer, 'relation', v_relation,
    'visibility', CASE WHEN p.user_id = p_viewer THEN to_jsonb(p.visibility) END,
    'gamesPlayed', (SELECT coalesce(jsonb_agg(g.game ORDER BY g.game), '[]'::jsonb) FROM (SELECT DISTINCT game FROM public.sim_laps l WHERE l.user_id = p.user_id AND NOT l.hidden
      AND (p_viewer = p.user_id OR l.social_publication_allowed)) g),
    'personalBestsCount', v_count, 'bestLaps', v_best);
END $$;

CREATE OR REPLACE FUNCTION public.sim_share_view(p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sim_shares; p public.sim_profiles; v_driver jsonb; v_lap jsonb; v_session jsonb; ses public.sim_sessions;
BEGIN
  SELECT * INTO s FROM public.sim_shares WHERE token_hash = p_token_hash AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.sim_profiles WHERE user_id = s.created_by;
  IF FOUND AND p.hidden THEN RETURN NULL; END IF;
  v_driver := CASE WHEN FOUND AND p.visibility <> 'private' THEN jsonb_build_object('handle', p.handle, 'displayName', p.display_name) END;
  IF s.lap_id IS NOT NULL THEN
    SELECT jsonb_build_object('id', l.id, 'game', l.game, 'track', jsonb_build_object('name', coalesce(t.name, l.track_name), 'lengthM', t.length_m),
      'car', jsonb_build_object('name', coalesce(c.name, l.car_name), 'class', c.class), 'lapNumber', l.lap_number, 'timeMs', l.time_ms, 'valid', l.valid,
      'startedAt', public.sim_iso(l.started_at), 'sectorsMs', to_jsonb(l.sector_ms), 'topSpeedKmh', l.top_speed_kmh)
      INTO v_lap
      FROM public.sim_laps l LEFT JOIN public.sim_track_catalog t ON t.id = l.track_id LEFT JOIN public.sim_car_catalog c ON c.id = l.car_id
      WHERE l.id = s.lap_id AND NOT l.hidden AND l.social_publication_allowed;
    IF v_lap IS NULL THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('kind', 'lap', 'createdAt', public.sim_iso(s.created_at), 'expiresAt', CASE WHEN s.expires_at IS NULL THEN NULL ELSE to_jsonb(public.sim_iso(s.expires_at)) END,
      'driver', v_driver, 'lap', v_lap);
  END IF;
  SELECT * INTO ses FROM public.sim_sessions WHERE id = s.session_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('game', ses.game, 'track', jsonb_build_object('name', t.name, 'lengthM', t.length_m), 'car', jsonb_build_object('name', c.name, 'class', c.class),
      'kind', ses.kind, 'startedAt', public.sim_iso(ses.started_at), 'endedAt', public.sim_iso(ses.ended_at), 'weather', ses.weather,
      'airTempC', ses.air_temp_c, 'trackTempC', ses.track_temp_c,
      'lapCount', (SELECT count(*) FROM public.sim_laps l WHERE l.session_id = ses.id AND NOT l.hidden AND l.social_publication_allowed),
      'bestLapMs', (SELECT min(l.time_ms) FROM public.sim_laps l WHERE l.session_id = ses.id AND NOT l.hidden AND l.social_publication_allowed AND l.valid AND l.time_ms > 0),
      'laps', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'lapNumber', x.lap_number, 'timeMs', x.time_ms, 'valid', x.valid,
          'startedAt', public.sim_iso(x.started_at), 'sectorsMs', to_jsonb(x.sector_ms), 'topSpeedKmh', x.top_speed_kmh) ORDER BY x.started_at, x.id), '[]'::jsonb)
        FROM (SELECT * FROM public.sim_laps l WHERE l.session_id = ses.id AND NOT l.hidden AND l.social_publication_allowed ORDER BY l.started_at, l.id LIMIT 500) x))
    INTO v_session
    FROM public.sim_track_catalog t, public.sim_car_catalog c WHERE t.id = ses.track_id AND c.id = ses.car_id;
  RETURN jsonb_build_object('kind', 'session', 'createdAt', public.sim_iso(s.created_at), 'expiresAt', CASE WHEN s.expires_at IS NULL THEN NULL ELSE to_jsonb(public.sim_iso(s.expires_at)) END,
    'driver', v_driver, 'session', v_session);
END $$;

CREATE OR REPLACE FUNCTION public.sim_share_file_path(p_token_hash text, p_lap uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.storage_path
  FROM public.sim_shares s JOIN public.sim_laps l ON l.user_id = s.created_by AND l.id = p_lap AND NOT l.hidden AND l.social_publication_allowed
    AND (s.lap_id = l.id OR (s.session_id IS NOT NULL AND l.session_id = s.session_id))
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM public.sim_profiles p WHERE p.user_id = s.created_by AND p.hidden)
$$;
