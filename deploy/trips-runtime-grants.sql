-- Run as migration administrator after migration 0007; never grant schema ownership.
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_trips TO aviquiz_runtime;
