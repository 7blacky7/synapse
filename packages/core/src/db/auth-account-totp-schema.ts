export const AUTH_ACCOUNT_TOTP_SCHEMA_SQL = `
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS login_name TEXT;
UPDATE auth_accounts SET login_name = 'admin'
 WHERE id = '00000000-0000-4000-8000-000000000001' AND login_name IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_accounts_login_name ON auth_accounts(login_name)
 WHERE login_name IS NOT NULL;

CREATE TABLE IF NOT EXISTS auth_account_totp (
  account_id UUID PRIMARY KEY REFERENCES auth_accounts(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ,
  letzter_zeitschritt BIGINT
);
`;
