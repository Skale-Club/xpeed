-- A request survives account erasure. The application can only queue its current account.
CREATE TABLE public.account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid UNIQUE REFERENCES public.app_accounts(id) ON DELETE SET NULL,
  storage_owner uuid,
  storage_target_hash text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'verified_support')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'storage_pending', 'complete')),
  erased_at timestamptz,
  completed_at timestamptz
);
CREATE INDEX account_deletion_pending_idx ON public.account_deletion_requests (requested_at) WHERE status = 'pending';

CREATE TABLE public.account_deletion_storage (
  request_id uuid NOT NULL REFERENCES public.account_deletion_requests(id) ON DELETE CASCADE,
  bucket text NOT NULL,
  path text NOT NULL,
  PRIMARY KEY (request_id, bucket, path)
);

CREATE TABLE public.account_deletion_tombstones (
  identity_digest bytea PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES public.account_deletion_requests(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_storage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_tombstones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_requests, public.account_deletion_storage, public.account_deletion_tombstones
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.request_account_deletion(p_confirmation text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  owner_id uuid := public.current_app_user_id();
  receipt public.account_deletion_requests;
  wait_seconds integer;
BEGIN
  IF p_confirmation IS DISTINCT FROM 'delete-xpeed-account' OR owner_id IS NULL
    OR coalesce(auth.jwt()#>>'{firebase,sign_in_provider}', '') NOT IN ('google.com', 'phone', 'custom') THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.app_accounts WHERE id = owner_id FOR KEY SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  wait_seconds := public.sim_rate_hit('account-delete:' || encode(sha256(convert_to(owner_id::text, 'UTF8')), 'hex'), 5, 60);
  IF wait_seconds > 0 THEN RETURN jsonb_build_object('wait', wait_seconds); END IF;

  INSERT INTO public.account_deletion_requests (account_id) VALUES (owner_id)
  ON CONFLICT (account_id) DO NOTHING;
  SELECT * INTO STRICT receipt FROM public.account_deletion_requests WHERE account_id = owner_id;
  RETURN jsonb_build_object('id', receipt.id, 'status', receipt.status);
END;
$$;
REVOKE ALL ON FUNCTION public.request_account_deletion(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_account_deletion(text) TO authenticated;

-- Domains and JSON encoding keep the tuple unambiguous even when subjects include separators.
CREATE FUNCTION public.account_deletion_identity_digest(p_issuer text, p_tenant text, p_subject text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT sha256(convert_to(jsonb_build_array('xpeed-deletion:v1', p_issuer, p_tenant, p_subject)::text, 'UTF8'));
$$;
REVOKE ALL ON FUNCTION public.account_deletion_identity_digest(text, text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.block_deleted_xpeed_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_deletion_tombstones
    WHERE identity_digest = public.account_deletion_identity_digest(NEW.issuer, NEW.tenant_id, NEW.subject)) THEN
    RAISE EXCEPTION 'Xpeed sign-in unavailable for this identity' USING ERRCODE = '28000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.block_deleted_xpeed_identity() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER block_deleted_xpeed_identity BEFORE INSERT OR UPDATE ON public.google_auth_identities
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_xpeed_identity();
