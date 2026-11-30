-- Run creation, run completion and the daily budget as single statements. Each used to be a transaction of four to eleven separate
-- statements, one network round trip apiece. As functions they cost one round trip and keep the same guarantees: they run as the calling
-- role (SECURITY INVOKER), so row-level security applies exactly as before, and any rejection raises an error that rolls back everything the
-- call did, so a refused run leaves no row and no used slot.

-- create_run raises SQLSTATE P0404 (message not found), P0409 (idempotency key used for another message) and P0429 (a limit; DETAIL holds the
-- seconds until a slot frees, empty for the daily run cap).
CREATE FUNCTION create_run(
  p_org uuid, p_message uuid, p_run uuid, p_key text, p_visitor text, p_net text,
  p_prompt_version text, p_mode text, p_day date, p_cost_cap bigint, p_max_runs int,
  p_visitor_hour int, p_visitor_day int, p_net_hour int, p_net_day int, p_stale_s int
) RETURNS TABLE (run_id uuid, created boolean, message_id uuid, resident_id uuid, message_text text, unit text, preferred_language text)
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  msg record;
  held record;
  inserted int;
  slots int;
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true), set_config('app.resident_id', '', true), set_config('app.view', 'inbox', true);
  SELECT m.id, m.text, m.resident_id, s.unit, s.preferred_language::text AS preferred_language INTO msg
    FROM messages m JOIN residents s ON s.id = m.resident_id
   WHERE m.id = p_message AND (m.source = 'seeded' OR (m.visitor_hash IS NOT NULL AND m.visitor_hash = p_visitor));
  IF NOT FOUND THEN RAISE EXCEPTION 'message not found' USING ERRCODE = 'P0404'; END IF;
  -- The strict scope for the insert; the inbox view stays on so the visitor's runs can be counted across residents.
  PERFORM set_config('app.resident_id', msg.resident_id::text, true);

  IF p_visitor IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtext('run:' || p_visitor)); END IF;
  IF p_net IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtext('net:' || p_net)); END IF;
  -- Single flight per (message, visitor): the lock serialises concurrent calls; runs_single_flight_idx is the backstop.
  PERFORM pg_advisory_xact_lock(hashtext('flight:' || msg.id || ':' || COALESCE(p_visitor, '')));

  -- A run whose process died stays 'running'; after p_stale_s it is closed so it cannot block the message forever.
  UPDATE runs SET status = 'failed', finished_at = now()
   WHERE runs.message_id = msg.id AND COALESCE(visitor_hash, '') = COALESCE(p_visitor, '') AND status = 'running'
     AND created_at < now() - make_interval(secs => p_stale_s);

  -- A key already used is answered before the single-flight join: a reused key for a different message is a conflict even while that
  -- message has a run in flight. Row-level security hides other residents' rows, so those fall through to the insert below.
  SELECT r.id, r.message_id INTO held FROM runs r WHERE r.idempotency_key = p_key;
  IF FOUND THEN
    IF held.message_id <> msg.id THEN RAISE EXCEPTION 'idempotency key already used for a different message' USING ERRCODE = 'P0409'; END IF;
    RETURN QUERY SELECT held.id, false, msg.id, msg.resident_id, msg.text, msg.unit, msg.preferred_language;
    RETURN;
  END IF;
  SELECT r.id INTO held FROM runs r
   WHERE r.message_id = msg.id AND COALESCE(r.visitor_hash, '') = COALESCE(p_visitor, '') AND r.status = 'running' LIMIT 1;
  IF FOUND THEN
    RETURN QUERY SELECT held.id, false, msg.id, msg.resident_id, msg.text, msg.unit, msg.preferred_language;
    RETURN;
  END IF;

  INSERT INTO runs (id, organization_id, resident_id, message_id, prompt_version, mode, status, idempotency_key, visitor_hash, net_hash)
  VALUES (p_run, p_org, msg.resident_id, msg.id, p_prompt_version, p_mode, 'running', p_key, p_visitor, p_net)
  ON CONFLICT (organization_id, idempotency_key) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN
    -- Lost a race on the key to another visitor's call: the row is hidden from us, so this is a conflict that reveals nothing about it.
    RAISE EXCEPTION 'idempotency key already used for a different message' USING ERRCODE = 'P0409';
  END IF;

  IF p_visitor IS NOT NULL THEN
    SELECT count(*) INTO slots FROM runs WHERE visitor_hash = p_visitor AND created_at > now() - interval '60 minutes';
    IF slots > p_visitor_hour THEN
      RAISE EXCEPTION 'rate limit reached for this demo' USING ERRCODE = 'P0429', DETAIL = run_wait_seconds('visitor', p_visitor, 3600);
    END IF;
    SELECT count(*) INTO slots FROM runs WHERE visitor_hash = p_visitor AND created_at > now() - interval '24 hours';
    IF slots > p_visitor_day THEN
      RAISE EXCEPTION 'daily limit reached for this visitor; try again tomorrow' USING ERRCODE = 'P0429', DETAIL = run_wait_seconds('visitor', p_visitor, 86400);
    END IF;
  END IF;
  IF p_net IS NOT NULL THEN
    SELECT count(*) INTO slots FROM runs WHERE net_hash = p_net AND created_at > now() - interval '60 minutes';
    IF slots > p_net_hour THEN
      RAISE EXCEPTION 'rate limit reached for this network; try again later' USING ERRCODE = 'P0429', DETAIL = run_wait_seconds('net', p_net, 3600);
    END IF;
    SELECT count(*) INTO slots FROM runs WHERE net_hash = p_net AND created_at > now() - interval '24 hours';
    IF slots > p_net_day THEN
      RAISE EXCEPTION 'daily limit reached for this network; try again tomorrow' USING ERRCODE = 'P0429', DETAIL = run_wait_seconds('net', p_net, 86400);
    END IF;
  END IF;

  IF p_max_runs < 1 THEN RAISE EXCEPTION 'the demo''s daily run limit is reached; try again tomorrow (UTC)' USING ERRCODE = 'P0429'; END IF;
  INSERT INTO budget_days (organization_id, day, cap_micro_usd, runs_used) VALUES (p_org, p_day, p_cost_cap, 1)
  ON CONFLICT (organization_id, day) DO UPDATE SET runs_used = budget_days.runs_used + 1 WHERE budget_days.runs_used < p_max_runs;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted = 0 THEN RAISE EXCEPTION 'the demo''s daily run limit is reached; try again tomorrow (UTC)' USING ERRCODE = 'P0429'; END IF;

  RETURN QUERY SELECT p_run, true, msg.id, msg.resident_id, msg.text, msg.unit, msg.preferred_language;
END $$;

-- Seconds until the oldest run in the window leaves it, at least 1 and at most one day, as text for the error DETAIL.
CREATE FUNCTION run_wait_seconds(p_by text, p_key text, p_window_s int) RETURNS text
LANGUAGE sql SET search_path = public AS $$
  SELECT LEAST(86400, GREATEST(1, COALESCE(CEIL(EXTRACT(EPOCH FROM (min(created_at) + make_interval(secs => p_window_s) - now()))), p_window_s)))::int::text
    FROM runs
   WHERE created_at > now() - make_interval(secs => p_window_s)
     AND CASE p_by WHEN 'visitor' THEN visitor_hash = p_key ELSE net_hash = p_key END
$$;

CREATE FUNCTION finish_run(
  p_org uuid, p_resident uuid, p_run uuid, p_mode text, p_intent text, p_urgency text, p_language text, p_route text,
  p_reasons jsonb, p_segments jsonb, p_facts jsonb, p_verification jsonb, p_flags jsonb
) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true), set_config('app.resident_id', p_resident::text, true), set_config('app.view', '', true);
  UPDATE runs SET mode = p_mode, intent = p_intent, urgency = p_urgency, language = p_language, route = p_route, route_reasons = p_reasons,
         segments = p_segments, facts = p_facts, verification = p_verification, flags = p_flags, status = 'completed', finished_at = now()
   WHERE id = p_run;
END $$;

-- The daily spend cap. reserve_budget succeeds only if reserved + spent + estimate stays within the cap, in one conditional statement, so two
-- simultaneous calls cannot both spend the last of it.
CREATE FUNCTION reserve_budget(p_org uuid, p_day date, p_cap bigint, p_estimate bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE granted int;
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true), set_config('app.resident_id', '', true), set_config('app.view', '', true);
  INSERT INTO budget_days (organization_id, day, cap_micro_usd, reserved_micro_usd) VALUES (p_org, p_day, p_cap, p_estimate)
  ON CONFLICT (organization_id, day) DO UPDATE
    SET reserved_micro_usd = budget_days.reserved_micro_usd + EXCLUDED.reserved_micro_usd, cap_micro_usd = EXCLUDED.cap_micro_usd
    WHERE budget_days.reserved_micro_usd + budget_days.spent_micro_usd + EXCLUDED.reserved_micro_usd <= EXCLUDED.cap_micro_usd;
  GET DIAGNOSTICS granted = ROW_COUNT;
  RETURN granted = 1;
END $$;

CREATE FUNCTION settle_budget(p_org uuid, p_day date, p_estimate bigint, p_actual bigint) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.org_id', p_org::text, true), set_config('app.resident_id', '', true), set_config('app.view', '', true);
  UPDATE budget_days SET reserved_micro_usd = greatest(reserved_micro_usd - p_estimate, 0), spent_micro_usd = spent_micro_usd + LEAST(p_actual, p_estimate)
   WHERE organization_id = p_org AND day = p_day;
END $$;

REVOKE ALL ON FUNCTION create_run, run_wait_seconds, finish_run, reserve_budget, settle_budget FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_run, run_wait_seconds, finish_run, reserve_budget, settle_budget TO copilot_app;
