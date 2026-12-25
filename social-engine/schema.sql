PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS clients(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS accounts(
 tenant TEXT REFERENCES clients, id TEXT, platform TEXT NOT NULL, handle TEXT NOT NULL,
 remote TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(tenant,id));
CREATE UNIQUE INDEX IF NOT EXISTS live_account ON accounts(tenant,platform,handle) WHERE active=1;
CREATE TABLE IF NOT EXISTS videos(
 tenant TEXT REFERENCES clients, id TEXT, data BLOB NOT NULL, PRIMARY KEY(tenant,id));
CREATE TABLE IF NOT EXISTS jobs(
 tenant TEXT, id TEXT, account TEXT NOT NULL, video TEXT, post TEXT,
 text TEXT NOT NULL, keyword TEXT, answer TEXT, source TEXT,
 idem TEXT NOT NULL, fingerprint TEXT NOT NULL, zone TEXT, due INTEGER NOT NULL,
 next_run INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL CHECK(state IN ('scheduled','retry','done','failed','cancelled')),
 remote TEXT, PRIMARY KEY(tenant,id), UNIQUE(tenant,idem),
 FOREIGN KEY(tenant,account) REFERENCES accounts(tenant,id),
 FOREIGN KEY(tenant,video) REFERENCES videos(tenant,id),
 FOREIGN KEY(tenant,post) REFERENCES jobs(tenant,id),
 CHECK((video IS NULL) != (post IS NULL)));
CREATE INDEX IF NOT EXISTS queue ON jobs(tenant,state,next_run);
CREATE TABLE IF NOT EXISTS events(
 tenant TEXT, post TEXT, source TEXT, fingerprint TEXT NOT NULL, reply TEXT,
 PRIMARY KEY(tenant,post,source),
 FOREIGN KEY(tenant,post) REFERENCES jobs(tenant,id),
 FOREIGN KEY(tenant,reply) REFERENCES jobs(tenant,id));
