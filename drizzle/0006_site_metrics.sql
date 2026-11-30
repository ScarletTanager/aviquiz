CREATE TABLE app_grants_metrics (user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,permission TEXT NOT NULL CHECK(permission IN ('system.admin','users.invite','experiment.id-tips','annotations.read','annotations.edit','annotations.publish','metrics.view')),PRIMARY KEY(user_id,permission));
--> statement-breakpoint
INSERT INTO app_grants_metrics SELECT user_id,permission FROM app_grants;
--> statement-breakpoint
DROP TABLE app_grants;
--> statement-breakpoint
ALTER TABLE app_grants_metrics RENAME TO app_grants;
--> statement-breakpoint
CREATE TABLE metrics_totals (day TEXT PRIMARY KEY NOT NULL, visits INTEGER NOT NULL DEFAULT 0, starts INTEGER NOT NULL DEFAULT 0, finishes INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, questions INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE metrics_presence (visitor TEXT NOT NULL,day TEXT NOT NULL,visits INTEGER NOT NULL DEFAULT 0,starts INTEGER NOT NULL DEFAULT 0,questions INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(visitor,day));
--> statement-breakpoint
CREATE INDEX metrics_presence_day ON metrics_presence(day);
--> statement-breakpoint
CREATE TABLE metrics_visitors (visitor TEXT PRIMARY KEY NOT NULL,last_seen BIGINT NOT NULL);
--> statement-breakpoint
CREATE TABLE metrics_receipts (id TEXT PRIMARY KEY NOT NULL,fingerprint TEXT NOT NULL,processed INTEGER NOT NULL DEFAULT 0,expires_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX metrics_receipts_expiry ON metrics_receipts(expires_at);
--> statement-breakpoint
CREATE TABLE metrics_quizzes (id TEXT PRIMARY KEY NOT NULL,visitor TEXT NOT NULL,started_day TEXT NOT NULL,length INTEGER NOT NULL,finished INTEGER NOT NULL DEFAULT 0,practiced INTEGER NOT NULL DEFAULT 0,expires_at BIGINT NOT NULL);
--> statement-breakpoint
CREATE INDEX metrics_quizzes_expiry ON metrics_quizzes(expires_at);
--> statement-breakpoint
CREATE TABLE metrics_questions (quiz TEXT NOT NULL REFERENCES metrics_quizzes(id) ON DELETE CASCADE,question INTEGER NOT NULL,PRIMARY KEY(quiz,question));
--> statement-breakpoint
