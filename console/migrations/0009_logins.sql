-- Passwords for the people an admin adds as students, so each can sign in and see the GPU labs assigned to them. Salted PBKDF2 hashes only.
-- Admins sign in with the CONSOLE_ADMIN_* secrets, not with this table.
CREATE TABLE IF NOT EXISTS logins (
  email         TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
