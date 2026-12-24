-- Authentication is opt-in. Existing HTTP and TCP monitors retain their behavior.
ALTER TABLE monitors ADD COLUMN http_auth_mode TEXT NOT NULL DEFAULT 'none'
  CHECK (http_auth_mode IN ('none', 'cloudflare_access'));
