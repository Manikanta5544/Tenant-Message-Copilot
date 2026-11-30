// Ordered list of migrations the app expects. /api/ready compares it to schema_migrations.
export const MIGRATIONS = [
  "0001_init.sql",
  "0002_integrity.sql",
  "0003_rls.sql",
  "0004_view_grants.sql",
  "0005_mock_mode.sql",
  "0006_abuse_limits.sql",
  "0007_review_actions.sql",
  "0008_visitor_run_selection.sql",
  "0009_single_flight.sql",
  "0010_run_net_hash.sql",
  "0011_run_functions.sql",
  "0012_message_indexes.sql",
  "0013_change_notifications.sql",
  "0014_review_discard_escalate.sql",
] as const;
