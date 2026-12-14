CREATE TABLE IF NOT EXISTS sessions(
 id TEXT PRIMARY KEY, connection TEXT UNIQUE NOT NULL, host TEXT NOT NULL, seen INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS approvals(
 code TEXT PRIMARY KEY, connection TEXT UNIQUE NOT NULL, host TEXT NOT NULL,
 action TEXT NOT NULL, room TEXT, alias TEXT, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS members(
 id TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions,
 room TEXT NOT NULL, alias TEXT NOT NULL, profile TEXT NOT NULL DEFAULT '{}',
 active INTEGER NOT NULL DEFAULT 1, UNIQUE(room,id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS aliases ON members(room,alias) WHERE active=1;
CREATE UNIQUE INDEX IF NOT EXISTS roles ON members(room,session) WHERE active=1;
CREATE TABLE IF NOT EXISTS messages(
 id TEXT PRIMARY KEY, room TEXT NOT NULL, sender TEXT NOT NULL,
 body TEXT NOT NULL, correlation TEXT NOT NULL, parent TEXT, created INTEGER NOT NULL,
 request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
 UNIQUE(sender,request_key), UNIQUE(room,id),
 FOREIGN KEY(room,sender) REFERENCES members(room,id),
 FOREIGN KEY(room,parent) REFERENCES messages(room,id)
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries(
 id TEXT PRIMARY KEY, room TEXT NOT NULL, message TEXT NOT NULL, recipient TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','acknowledged','dead_letter','cancelled')),
 generation INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 owner TEXT, available INTEGER NOT NULL DEFAULT 0,
 UNIQUE(message,recipient),
 FOREIGN KEY(room,message) REFERENCES messages(room,id),
 FOREIGN KEY(room,recipient) REFERENCES members(room,id)
) STRICT;
CREATE INDEX IF NOT EXISTS inbox ON deliveries(recipient,state,available);

CREATE TABLE IF NOT EXISTS wake_requests(
 code TEXT PRIMARY KEY REFERENCES approvals ON DELETE CASCADE,
 member TEXT NOT NULL REFERENCES members, config TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS wake_targets(
 member TEXT PRIMARY KEY REFERENCES members, host TEXT NOT NULL,
 resume_id TEXT, cwd TEXT, model TEXT, agent TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS wakes(
 id TEXT PRIMARY KEY, member TEXT NOT NULL REFERENCES members,
 delivery TEXT NOT NULL REFERENCES deliveries, host TEXT NOT NULL,
 correlation TEXT NOT NULL, started INTEGER NOT NULL, deadline INTEGER NOT NULL,
 finished INTEGER, outcome TEXT NOT NULL, exit_code INTEGER,
 token_hash TEXT UNIQUE, child_pid INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS active_wake ON wakes(member) WHERE finished IS NULL;
CREATE INDEX IF NOT EXISTS wake_history ON wakes(member,started);
CREATE INDEX IF NOT EXISTS wake_delivery ON wakes(delivery,started);
CREATE INDEX IF NOT EXISTS wake_thread ON wakes(correlation);
CREATE INDEX IF NOT EXISTS wake_daily ON wakes(started);
