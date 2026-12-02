CREATE TABLE saved_trips (
 id TEXT PRIMARY KEY NOT NULL,
 owner_user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
 slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 10),
 title TEXT NOT NULL,
 document_json TEXT NOT NULL,
 visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','public')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 mutation TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(owner_user_id,slot)
);
