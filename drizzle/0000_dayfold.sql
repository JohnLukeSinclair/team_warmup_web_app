CREATE TABLE accounts (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT UNIQUE NOT NULL,
  salt TEXT NOT NULL,
  digest TEXT NOT NULL,
  rounds INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX sessions_expiry ON sessions(expires);
--> statement-breakpoint
CREATE TABLE lists (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX lists_owner ON lists(user_id, created);
--> statement-breakpoint
CREATE TABLE items (
  id TEXT PRIMARY KEY NOT NULL,
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 300),
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
  created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX items_parent ON items(list_id, done, created);
--> statement-breakpoint
CREATE TABLE auth_limits (
  bucket TEXT PRIMARY KEY NOT NULL,
  attempts INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX auth_limits_expiry ON auth_limits(expires);
