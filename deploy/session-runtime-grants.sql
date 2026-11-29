-- Apply as schema owner after migration 0005; never expose session rows to clients.
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_login_transactions, auth_sessions TO aviquiz_runtime;
