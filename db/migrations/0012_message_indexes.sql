-- The inbox reads every seeded message plus the caller's own. With no index for that predicate the planner read all of an organisation's
-- messages (7,146 rows per resident at 50,000 messages, 12 to 15 ms) and discarded the rest; these two partial indexes make it a BitmapOr over
-- exactly the rows returned (0.2 to 0.3 ms at the same volume). CREATE INDEX holds a write lock on messages for the build, which is
-- milliseconds at this size, and the migration runner's transaction rules out CONCURRENTLY.
CREATE INDEX messages_seeded_idx ON messages (organization_id, resident_id) WHERE source = 'seeded';
CREATE INDEX messages_visitor_idx ON messages (visitor_hash) WHERE visitor_hash IS NOT NULL;
