-- Apply as schema owner after migration 0006. No new viewer grants are created.
GRANT SELECT, INSERT, UPDATE, DELETE ON metrics_totals, metrics_presence, metrics_visitors, metrics_receipts, metrics_quizzes, metrics_questions TO aviquiz_runtime;
