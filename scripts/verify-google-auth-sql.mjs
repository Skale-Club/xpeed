// Real PostgreSQL/WASM, entirely in memory. No .env, network, or remote credentials.
// Install isolated tooling: npm install --prefix node_modules/.xpeed-audit-tools --no-save --ignore-scripts @electric-sql/pglite
// node scripts/verify-processing-sql.mjs [--bootstrap]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { PGlite } = await import(pathToFileURL(resolve(root, 'node_modules/.xpeed-audit-tools/node_modules/@electric-sql/pglite/dist/index.js')).href);
const db = new PGlite();
const migration = name => readFileSync(resolve(root, 'supabase/migrations', name), 'utf8');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', ADMIN = '33333333-3333-4333-8333-333333333333';
const car = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', otherCar = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const trip = 'aaaaaaaa-1111-4111-8111-111111111111', recorded = 'aaaaaaaa-2222-4222-8222-222222222222';
const checks = [];
const check = async (name, test) => { await test(); checks.push(name); };
const compat = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, phone text, email_confirmed_at timestamptz, phone_confirmed_at timestamptz, raw_user_meta_data jsonb DEFAULT '{}', raw_app_meta_data jsonb DEFAULT '{}', created_at timestamptz DEFAULT now(), last_sign_in_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_user::text $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, metadata jsonb);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array($1,'/'))[1:array_length(string_to_array($1,'/'),1)-1] $$;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
GRANT ALL ON storage.objects,storage.buckets TO anon,authenticated,service_role;
`;
const asUser = async (id, role = 'authenticated') => {
  await db.exec(`RESET ROLE; SET ROLE ${role}`);
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [id ?? '']);
};
const payload = { rows: [{ t_seconds: 0, t_timestamp: null, data: { Coolant: 120 } }, { t_seconds: 20, data: { Coolant: 120 } }], flags: [{ severity: 'critical', canonical_key: 'coolant_temp', parameter_key: 'Coolant', message: 'Hot', evidence: { max: 120 } }], summary: { summaries: [], marker: 'new' }, report: { version: 1, marker: 'new' }, columns: ['Time','Coolant'], row_count: 2, duration_seconds: 20, active_dtcs: ['P0300'], ruleset_id: 'generic-petrol', ruleset_matched_via: 'engine', report_version: 1, processing_version: 'processing-2' };
const snapshot = async () => (await db.query(`SELECT jsonb_build_object('trip',(SELECT to_jsonb(s) FROM public.sessions s WHERE id='${trip}'), 'rows',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM public.session_rows r WHERE session_id='${trip}'), 'flags',(SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM public.session_flags f WHERE session_id='${trip}')) AS state`)).rows[0].state;

try {
  await db.exec(compat);
  if (process.argv.includes('--bootstrap')) {
    const applied = [];
    let failure = null;
    for (const name of readdirSync(resolve(root, 'supabase/migrations')).filter(n => n.endsWith('.sql')).sort()) {
      try { await db.exec(`BEGIN;\n${migration(name)}\nCOMMIT;`); applied.push(name); }
      catch (error) { await db.exec('ROLLBACK'); failure = { migration: name, message: error.message, code: error.code }; break; }
    }
    if (!failure) {
      await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2),($3,$4),($5,$6)',[A,'a@example.test',B,'b@example.test',ADMIN,'admin@example.test']);
      await db.exec("INSERT INTO public.app_accounts(id,legacy_auth_id,email) SELECT id,id,email FROM auth.users ON CONFLICT DO NOTHING");
      await asUser(A); await db.query('INSERT INTO public.car_profiles(id,user_id,name,is_admin) VALUES($1,$2,$3,true)',[car,A,'Car A']);
      assert.equal((await db.query('SELECT is_admin FROM public.car_profiles WHERE id=$1',[car])).rows[0].is_admin,false);
      await asUser(B); await db.query('INSERT INTO public.car_profiles(id,user_id,name) VALUES($1,$2,$3)',[otherCar,B,'Car B']);
      await asUser(A);
      const save = () => db.query('SELECT public.store_recorded_session($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) AS saved',[trip,A,car,'a'.repeat(64),'original.csv',null,null,'original',JSON.stringify(payload)]);
      await check('real migrated policies allow A to publish once and recognize retry',async () => { assert.equal((await save()).rows[0].saved,true); assert.equal((await save()).rows[0].saved,false); });
      const conversation='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const issue='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const share='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      await db.query('INSERT INTO public.chat_conversations(id,user_id,car_profile_id,title) VALUES($1,$2,$3,$4)',[conversation,A,car,'A chat']);
      await db.query("INSERT INTO public.session_photos(session_id,user_id,storage_path) VALUES($1,$2,$3)",[trip,A,`${A}/photo.png`]);
      await db.query("INSERT INTO public.maintenance_events(user_id,car_profile_id,event_type,performed_at) VALUES($1,$2,'inspection','2026-10-29')",[A,car]);
      await db.query("INSERT INTO public.vehicle_issues(id,user_id,car_profile_id,canonical_key,title,severity,first_seen_at,last_seen_at) VALUES($1,$2,$3,'coolant_temp','Hot','serious',now(),now())",[issue,A,car]);
      const publish = () => db.query('INSERT INTO public.shared_reports(id,user_id,session_id) VALUES($1,$2,$3)', [share, A, trip]);
      await check('publishing a Real diagnostic share requires the current terms', async () => {
        assert.equal((await db.query('SELECT public.my_play_terms() AS accepted')).rows[0].accepted, false);
        await assert.rejects(publish(), (error) => error.message === 'terms_acceptance_required');
        assert.equal((await db.query('SELECT public.accept_play_terms($1) AS accepted', ['previous-version'])).rows[0].accepted, false);
        assert.equal((await db.query('SELECT public.accept_play_terms($1) AS accepted', ['2026-12-02'])).rows[0].accepted, true);
        assert.equal((await db.query('SELECT public.my_play_terms() AS accepted')).rows[0].accepted, true);
        await publish();
        await assert.rejects(db.query('SELECT id FROM public.play_content_reports'), { code: '42501' });
      });
      await check('Companion creates a private driver before consent, without publishing profile edits or friend requests', async () => {
        await db.exec('RESET ROLE');
        await db.query('SELECT public.sim_ensure_profile($1)', [B]);
        assert.equal((await db.query('SELECT visibility FROM public.sim_profiles WHERE user_id = $1', [B])).rows[0].visibility, 'private');
        await assert.rejects(db.query("UPDATE public.sim_profiles SET visibility = 'public' WHERE user_id = $1", [B]),
          (error) => error.message === 'terms_acceptance_required');
        const change = (handle, name) => db.query('SELECT public.sim_set_profile($1, $2, $3, NULL)', [B, handle, name]);
        await assert.rejects(change('private_driver', null), (error) => error.message === 'terms_acceptance_required');
        await assert.rejects(change(null, 'Private driver'), (error) => error.message === 'terms_acceptance_required');
        await db.query('SELECT public.sim_ensure_profile($1)', [A]);
        const recipient = (await db.query('SELECT handle FROM public.sim_profiles WHERE user_id = $1', [A])).rows[0].handle;
        await assert.rejects(db.query('SELECT public.sim_friend_request($1, $2)', [B, recipient]),
          (error) => error.message === 'terms_acceptance_required');
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sim_friendships WHERE requested_by = $1', [B])).rows[0].n, 0);
        const blocked = await db.query('SELECT public.sim_friend_block($1, $2) AS result', [B, recipient]);
        assert.equal(blocked.rows[0].result.status, 'ok');
        const unblocked = await db.query('SELECT public.sim_friend_remove($1, $2) AS result', [B, recipient]);
        assert.equal(unblocked.rows[0].result.status, 'ok');
        await asUser(A);
      });
      await check('an existing public driver records privately until renewed terms approval', async () => {
        await asUser(B);
        await db.query("SELECT public.accept_play_terms('2026-12-02')");
        await db.exec('RESET ROLE');
        await db.query("UPDATE public.sim_profiles SET visibility = 'public' WHERE user_id = $1", [B]);
        const addLap = async (identity, time, sessionId) => (await db.query(`INSERT INTO public.sim_laps
          (user_id, identity, game, track_name, car_name, lap_number, time_ms, valid, plausible, started_at,
           sample_count, size_bytes, storage_path, session_id, social_publication_allowed)
          VALUES ($1, $2, 'ac', 'Fixture Circuit', 'Fixture Car', 1, $3, true, true, now(), 10, 100, $2, $4, true)
          RETURNING id, track_id, car_id, session_id, social_publication_allowed`, [B, identity, time, sessionId])).rows[0];
        const existing = await addLap('existing', 90000, null);
        await db.query("INSERT INTO public.sim_shares(token_hash, session_id, created_by) VALUES ('fixture', $1, $2)", [existing.session_id, B]);
        // Simulate an existing publication when the account has yet to acknowledge the new terms.
        await db.query('DELETE FROM public.play_terms_acceptances WHERE user_id = $1', [B]);
        const next = await addLap('next', 80000, existing.session_id);
        assert.equal(next.social_publication_allowed, false, 'explicit input cannot bypass the trigger');
        const board = () => db.query("SELECT lap_id FROM public.sim_board_laps($1, $2, $3, 'public') ORDER BY time_ms",
          [A, existing.track_id, existing.car_id]);
        const coverage = () => db.query("SELECT public.sim_share_file_path('fixture', $1) AS path", [next.id]);
        const shared = () => db.query("SELECT public.sim_share_view('fixture') AS view");
        const catalog = () => db.query("SELECT public.sim_leaderboard_catalog($1, 'track', 'ac', $2) AS items", [A, existing.track_id]);
        const handle = (await db.query('SELECT handle FROM public.sim_profiles WHERE user_id = $1', [B])).rows[0].handle;
        const driver = () => db.query('SELECT public.sim_profile_page($1, $2) AS profile', [A, handle]);
        assert.deepEqual((await board()).rows.map(row => row.lap_id), [existing.id]);
        assert.equal((await catalog()).rows[0].items[0].lapCount, 1);
        assert.equal((await driver()).rows[0].profile.bestLaps[0].lapId, existing.id);
        assert.equal((await coverage()).rows[0].path, null);
        assert.equal((await shared()).rows[0].view.session.lapCount, 1);

        const privatized = await db.query("SELECT public.sim_set_profile($1, NULL, NULL, 'private') AS result", [B]);
        assert.equal(privatized.rows[0].result.status, 'ok');
        const privateProfile = (await db.query('SELECT handle, visibility FROM public.sim_profiles WHERE user_id = $1', [B])).rows[0];
        assert.deepEqual(privateProfile, { handle, visibility: 'private' });

        await asUser(B);
        assert.equal((await db.query('SELECT id FROM public.sim_laps WHERE id = $1', [next.id])).rows[0].id, next.id);
        await assert.rejects(db.query('UPDATE public.sim_laps SET social_publication_allowed = true WHERE id = $1', [next.id]), { code: '42501' });
        await db.query("SELECT public.accept_play_terms('2026-12-02')");
        await db.exec('RESET ROLE');
        const makePublic = await db.query("SELECT public.sim_set_profile($1, NULL, NULL, 'public') AS result", [B]);
        assert.equal(makePublic.rows[0].result.status, 'ok');
        const recipient = (await db.query('SELECT handle FROM public.sim_profiles WHERE user_id = $1', [A])).rows[0].handle;
        const friend = await db.query('SELECT public.sim_friend_request($1, $2) AS result', [B, recipient]);
        assert.equal(friend.rows[0].result.status, 'pending');
        assert.deepEqual((await board()).rows.map(row => row.lap_id), [next.id, existing.id]);
        assert.equal((await catalog()).rows[0].items[0].lapCount, 2);
        assert.equal((await driver()).rows[0].profile.bestLaps[0].lapId, next.id);
        assert.equal((await coverage()).rows[0].path, 'next');
        assert.equal((await shared()).rows[0].view.session.lapCount, 2);
        const changed = await db.query("SELECT public.sim_set_profile($1, 'private_driver', 'Private driver', 'private') AS result", [B]);
        assert.equal(changed.rows[0].result.status, 'ok');
        await asUser(A);
      });
      await db.query("INSERT INTO storage.objects(bucket_id,name) VALUES('session-csv',$1)",[`${A}/original.csv`]);
      await asUser(B);
      await check('B cannot list A trips, readings, flags, issues, chat, maintenance, photos or storage',async () => {
        for (const table of ['sessions','session_rows','session_flags','vehicle_issues','chat_conversations','maintenance_events','session_photos']) {
          assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n,0,table);
        }
        assert.equal((await db.query("SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id='session-csv'")).rows[0].n,0);
      });
      await check('cross-owner parent relationships and RPCs are rejected',async () => {
        await assert.rejects(save());
        await assert.rejects(db.query('SELECT public.reprocess_session($1,$2::jsonb)',[trip,JSON.stringify(payload)]));
        await assert.rejects(db.query("INSERT INTO public.session_photos(session_id,user_id,storage_path) VALUES($1,$2,'fake')",[trip,B]));
        await assert.rejects(db.query("INSERT INTO public.chat_conversations(user_id,car_profile_id,title) VALUES($1,$2,'fake')",[B,car]));
        await assert.rejects(db.query("INSERT INTO public.maintenance_events(user_id,car_profile_id,event_type,performed_at) VALUES($1,$2,'inspection','2026-10-29')",[B,car]));
        await assert.rejects(db.query("INSERT INTO public.vehicle_issue_occurrences(issue_id,session_id,severity,occurred_at) VALUES($1,$2,'serious',now())",[issue,trip]));
        await assert.rejects(db.query("INSERT INTO storage.objects(bucket_id,name) VALUES('session-csv',$1)",[`${A}/fake.csv`]));
      });
      // Fixture admin promotion is privileged setup, never an API operation.
      await db.exec('RESET ROLE'); await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[ADMIN]);
      await db.exec('ALTER TABLE public.car_profiles DISABLE TRIGGER car_profiles_lock_is_admin_insert');
      await db.query("INSERT INTO public.car_profiles(user_id,name,is_admin) VALUES($1,'Admin Profile',true)",[ADMIN]);
      await db.exec('ALTER TABLE public.car_profiles ENABLE TRIGGER car_profiles_lock_is_admin_insert');
      await asUser(ADMIN);
      await check('support admin keeps SELECT but cannot reprocess or change A ownership',async () => {
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,1);
        await assert.rejects(db.query('SELECT public.reprocess_session($1,$2::jsonb)',[trip,JSON.stringify(payload)]));
        assert.equal((await db.query("UPDATE public.car_profiles SET name='corrupt' WHERE id=$1 RETURNING id",[car])).rows.length,0);
      });
      await asUser(null,'anon');
      await check('anon cannot list private data; an explicit share works until revoked',async () => {
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,0);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.shared_reports')).rows[0].n,0);
        assert.ok((await db.query('SELECT public.get_shared_report($1) AS report',[share])).rows[0].report);
        await asUser(A); await db.query('DELETE FROM public.shared_reports WHERE id=$1',[share]);
        await asUser(null,'anon');
        assert.equal((await db.query('SELECT public.get_shared_report($1) AS report',[share])).rows[0].report,null);
      });

      // Identity Platform claims are synthetic here; signature verification belongs
      // to the hosted gateway. These checks exercise real PostgreSQL RLS/RPCs.
      await db.exec('RESET ROLE');
      await db.exec("INSERT INTO public.google_auth_projects(project_id,tenant_id) VALUES('skaleclub','')");
      await check('legacy accounts created during the rollout retain usable application UUIDs', async () => {
        const late = '44444444-4444-4444-8444-444444444444';
        await db.exec('UPDATE public.google_auth_projects SET allow_legacy=true');
        await db.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'late@example.test',now())",[late]);
        assert.equal((await db.query('SELECT email_verified FROM public.app_accounts WHERE id=$1',[late])).rows[0].email_verified,true);
        await asUser(late);
        await db.query("INSERT INTO public.car_profiles(user_id,name) VALUES($1,'Late signup')",[late]);
        await db.exec('RESET ROLE; UPDATE public.google_auth_projects SET allow_legacy=false');
      });
      await db.query("UPDATE public.app_accounts SET email_verified=true WHERE id=$1",[A]);
      await db.query("UPDATE public.app_accounts SET phone='+15555550123',phone_verified=true WHERE id=$1",[B]);
      const asGoogle = async (uid, extra = {}) => {
        await db.exec('RESET ROLE; SET ROLE authenticated');
        await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[uid]);
        await db.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({
          sub:uid,iss:'https://securetoken.google.com/skaleclub',aud:'skaleclub',role:'authenticated',
          firebase:{sign_in_provider:'google.com'},...extra,
        })]);
      };
      const registerGoogle = async () => (await db.query('SELECT public.register_google_user() AS account')).rows[0].account;
      await check('Google migration keeps legacy UUID, trips, photos and storage paths',async () => {
        await asGoogle('firebase-uid-not-a-uuid',{email:'a@example.test',email_verified:true});
        assert.equal((await db.query('SELECT public.current_app_user_id() AS id')).rows[0].id,null);
        assert.equal((await registerGoogle()).id,A);
        assert.equal((await registerGoogle()).id,A);
        assert.equal((await db.query('SELECT public.current_app_user_id() AS id')).rows[0].id,A);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,1);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.session_photos')).rows[0].n,1);
        assert.equal((await db.query("SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id='session-csv'")).rows[0].n,1);
        await db.query('SELECT public.update_account_name($1)',['Ana Google']);
        assert.equal((await registerGoogle()).user_metadata.full_name,'Ana Google');
      });
      await check('phone migration keeps B UUID and cannot access A data',async () => {
        await asGoogle('phone-firebase-uid',{phone_number:'+15555550123',firebase:{sign_in_provider:'phone'}});
        assert.equal((await registerGoogle()).id,B);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,0);
        assert.equal((await db.query("SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id='session-csv'")).rows[0].n,0);
        await assert.rejects(db.query('SELECT public.reprocess_session($1,$2::jsonb)',[trip,JSON.stringify(payload)]));
      });
      await check('new Google accounts create cars without depending on auth.users',async () => {
        await asGoogle('brand-new-uid',{email:'new@example.test',email_verified:true});
        const account = await registerGoogle();
        assert.notEqual(account.id,A);assert.notEqual(account.id,B);
        await db.query("INSERT INTO public.car_profiles(name) VALUES('New Google car')");
        assert.equal((await db.query('SELECT user_id FROM public.car_profiles')).rows[0].user_id,account.id);
        await assert.rejects(db.query("INSERT INTO public.google_auth_identities(issuer,subject,account_id) VALUES('fake','fake',$1)",[A]));
        await assert.rejects(db.query("INSERT INTO public.google_auth_projects(project_id,tenant_id) VALUES('foreign','')"));
      });
      await check('unverified email cannot claim a legacy account; linked identities cannot be overwritten',async () => {
        await asGoogle('unverified-uid',{email:'a@example.test',email_verified:false,xpeed_user_id:A});
        assert.notEqual((await registerGoogle()).id,A);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,0);
        await asGoogle('another-uid',{email:'a@example.test',email_verified:true});
        await assert.rejects(registerGoogle());
      });
      await check('foreign projects, other app tenants and unsupported providers are denied',async () => {
        for (const extra of [
          {iss:'https://securetoken.google.com/foreign',aud:'foreign'},
          {firebase:{sign_in_provider:'google.com',tenant:'xpot'}},
          {firebase:{sign_in_provider:'password'}},
        ]) {
          await asGoogle('firebase-uid-not-a-uuid',extra);
          assert.equal((await db.query('SELECT public.current_app_user_id() AS id')).rows[0].id,null);
          await assert.rejects(registerGoogle());
          assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,0);
        }
      });
      await check('legacy Supabase sessions stop accessing data after Google cutover',async () => {
        await asUser(A);
        await db.query("SELECT set_config('request.jwt.claims','{}',false)");
        assert.equal((await db.query('SELECT public.current_app_user_id() AS id')).rows[0].id,null);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions')).rows[0].n,0);
      });
    }
    const result = { runtime: 'PGlite/PostgreSQL with synthetic auth/storage compatibility schema', applied, failure, checks, caveat: 'Real migrated SQL policies; not Supabase services, gateway, Storage server, or production migration certification.' };
    writeFileSync(resolve(root, 'docs/auth-google-cloud/sql-contract.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ applied: applied.length, failure, checks }));
    if (failure) process.exitCode = 1;
  } else {
    await db.exec(migration('20260206193301_820f8520-db2f-4ded-a40a-5eab76b49b13.sql'));
    await db.exec(`ALTER TABLE public.car_profiles ADD COLUMN user_id uuid REFERENCES auth.users(id);
      ALTER TABLE public.sessions ADD COLUMN user_id uuid REFERENCES auth.users(id), ADD COLUMN source_file_path text, ADD COLUMN source_csv text, ADD COLUMN active_dtcs jsonb, ADD COLUMN report jsonb, ADD COLUMN ruleset_id text, ADD COLUMN ruleset_matched_via text, ADD COLUMN report_version integer, ADD COLUMN processing_version integer NOT NULL DEFAULT 1;
      ALTER TABLE public.session_flags ADD COLUMN resolved boolean DEFAULT false;
      INSERT INTO auth.users(id,email) VALUES('${A}','a@example.test'),('${B}','b@example.test'),('${ADMIN}','admin@example.test');
      INSERT INTO public.car_profiles(id,user_id,name) VALUES('${car}','${A}','A'),('${otherCar}','${B}','B');
      INSERT INTO public.sessions(id,user_id,car_profile_id,source_filename,summary) VALUES('${trip}','${A}','${car}','original.csv','{"marker":"old"}');
      INSERT INTO public.session_rows(session_id,t_seconds,data) VALUES('${trip}',0,'{"old":1}');
      INSERT INTO public.session_flags(session_id,severity,canonical_key,parameter_key,message,resolved) VALUES('${trip}','critical','coolant_temp','Coolant','Old',true);`);
    await db.exec(migration('20260528000003_vehicle_issues.sql'));
    const triggerFunction = migration('20260528100000_security_hardening.sql').match(/CREATE OR REPLACE FUNCTION public.touch_vehicle_issue_updated_at\(\)[\s\S]*?\$\$;/)?.[0];
    assert.ok(triggerFunction); await db.exec(triggerFunction);
    await db.exec(`INSERT INTO public.vehicle_issues(id,user_id,car_profile_id,canonical_key,title,severity,first_seen_at,last_seen_at) VALUES('dddddddd-dddd-4ddd-8ddd-dddddddddddd','${A}','${car}','coolant_temp','Hot','serious',now(),now());`);
    await db.exec(migration('20261028000000_vehicle_issues_rebuild.sql'));
    // Explicit owner fixtures + admin SELECT prove the new functions' contract;
    // they do not stand in for a complete replay of every historical RLS policy.
    for (const table of ['car_profiles','sessions','session_rows','session_flags']) {
      const policies = await db.query('SELECT policyname FROM pg_policies WHERE schemaname=$1 AND tablename=$2', ['public',table]);
      for (const p of policies.rows) await db.exec(`DROP POLICY "${p.policyname.replaceAll('"','""')}" ON public.${table}`);
      const predicate = table === 'car_profiles' || table === 'sessions' ? 'user_id=auth.uid()' : 'session_id IN (SELECT id FROM public.sessions WHERE user_id=auth.uid())';
      await db.exec(`CREATE POLICY owner ON public.${table} FOR ALL TO authenticated USING(${predicate}) WITH CHECK(${predicate}); CREATE POLICY support_read ON public.${table} FOR SELECT TO authenticated USING(auth.uid()='${ADMIN}');`);
    }
    const sql = migration('20261029110000_stabilize_processing.sql');
    await check('additive upgrade and repeat preserve existing issue IDs', async () => {
      await db.exec(sql); await db.exec(sql);
      assert.equal((await db.query("SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='sessions' AND column_name='processing_version'")).rows[0].data_type,'text');
      assert.equal((await db.query('SELECT processing_version FROM public.sessions WHERE id=$1',[trip])).rows[0].processing_version,'1');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.vehicle_issues')).rows[0].n, 1);
      await db.exec("UPDATE public.vehicle_issues SET details='{}'");
      assert.ok((await db.query('SELECT updated_at FROM public.vehicle_issues')).rows[0].updated_at);
    });
    await asUser(A);
    const reprocess = p => db.query('SELECT public.reprocess_session($1,$2::jsonb)', [trip,JSON.stringify(p)]);
    await check('owner atomically replaces derivatives, preserves identity and resolved flag', async () => {
      await reprocess(payload);
      const state = await snapshot();
      assert.equal(state.trip.id, trip); assert.equal(state.trip.summary.marker,'new');
      assert.equal(state.rows.length,2); assert.equal(state.flags.length,1); assert.equal(state.flags[0].resolved,true);
    });
    await check('failed insert rolls back preceding update/deletes', async () => {
      const before = await snapshot();
      await assert.rejects(reprocess({ ...payload, summary: { marker:'corrupt' }, flags: [{...payload.flags[0], severity:'invalid'}] }));
      assert.deepEqual(await snapshot(), before);
    });
    const store = (id, hash = 'a'.repeat(64), p = payload) => db.query('SELECT public.store_recorded_session($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) AS published', [id,A,car,hash,'recorded.csv','2026-10-29T00:00:00Z',null,'Time,Coolant\n0,120\n20,120',JSON.stringify(p)]);
    await check('recording publishes once; retry keeps the same receipt and derivatives', async () => {
      assert.equal((await store(recorded)).rows[0].published,true);
      assert.equal((await store(recorded)).rows[0].published,false);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions WHERE id=$1',[recorded])).rows[0].n,1);
      await db.query('SELECT public.reprocess_session($1,$2::jsonb)',[recorded,JSON.stringify(payload)]);
      assert.equal((await store(recorded)).rows[0].published,false); // re-evaluation must keep receipt
      await assert.rejects(store(recorded,'b'.repeat(64)));
    });
    await check('failed recording publishes no partial session or data', async () => {
      const id='aaaaaaaa-4444-4444-8444-444444444444';
      await assert.rejects(store(id,'a'.repeat(64),{...payload,flags:[{...payload.flags[0],severity:'invalid'}]}));
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.sessions WHERE id=$1',[id])).rows[0].n,0);
    });
    await check('other owner and support admin cannot mutate A through either RPC', async () => {
      for (const id of [B,ADMIN]) { await asUser(id); await assert.rejects(reprocess(payload)); await assert.rejects(store(recorded)); }
    });
    await check('anon cannot execute either RPC', async () => {
      await asUser(null,'anon'); await assert.rejects(reprocess(payload)); await assert.rejects(store(recorded));
    });
    const result = { runtime: 'PostgreSQL in PGlite', checks, caveat: 'Focused schema/RLS fixtures; not whole-project Supabase/RLS, gateway or real simultaneous connections.' };
    writeFileSync(resolve(root,'docs/revisao-2026-10-29/processing-sql.json'),JSON.stringify(result,null,2)+'\n');
    console.log(`${checks.length} PostgreSQL checks passed: ${checks.join('; ')}`);
  }
} catch (error) {
  console.error(JSON.stringify({ message:error.message, code:error.code, where:error.where }));
  process.exitCode = 1;
} finally { await db.close(); }
