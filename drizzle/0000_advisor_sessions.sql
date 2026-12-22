CREATE TABLE advisor_sessions (
  room TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  guest TEXT,
  bucket TEXT NOT NULL,
  expires INTEGER NOT NULL,
  phase TEXT NOT NULL DEFAULT 'waiting',
  ticket TEXT,
  packet TEXT,
  uses INTEGER NOT NULL DEFAULT 0
);
