-- Tells listening application instances that something changed, so live views read when told instead of on a timer. Payloads are identifiers, a
-- sequence number and, on the inbox channel, the salted visitor hash that owns the change (empty for shared data), so an instance wakes only the
-- streams the change can affect. No message text or name is ever in a payload and the hash never reaches a client; every reader still fetches the
-- data through its own row-level-security scope. pg_notify is delivered on commit, and a
-- rolled-back write sends nothing. Identical payloads within one transaction collapse into one notification.
CREATE FUNCTION notify_trace_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tmc_run', NEW.run_id::text || ':' || NEW.seq::text);
  RETURN NULL;
END $$;
CREATE TRIGGER trace_events_notify AFTER INSERT ON trace_events FOR EACH ROW EXECUTE FUNCTION notify_trace_event();

CREATE FUNCTION notify_run_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tmc_inbox', NEW.id::text || ':' || coalesce(NEW.visitor_hash, ''));
  PERFORM pg_notify('tmc_run', NEW.id::text || ':0');
  RETURN NULL;
END $$;
CREATE TRIGGER runs_notify_insert AFTER INSERT ON runs FOR EACH ROW EXECUTE FUNCTION notify_run_change();
CREATE TRIGGER runs_notify_update AFTER UPDATE OF status, route, finished_at ON runs FOR EACH ROW EXECUTE FUNCTION notify_run_change();

CREATE FUNCTION notify_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tmc_inbox', NEW.run_id::text || ':' || NEW.visitor_hash);
  PERFORM pg_notify('tmc_run', NEW.run_id::text || ':0');
  RETURN NULL;
END $$;
CREATE TRIGGER review_actions_notify AFTER INSERT ON review_actions FOR EACH ROW EXECUTE FUNCTION notify_review();

CREATE FUNCTION notify_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tmc_inbox', NEW.id::text || ':' || coalesce(NEW.visitor_hash, ''));
  RETURN NULL;
END $$;
CREATE TRIGGER messages_notify AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION notify_message();
