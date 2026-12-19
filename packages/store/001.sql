-- Main database holds reviewed state and source provenance.
CREATE TABLE IF NOT EXISTS project(
  id TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL, path TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS source(
  id TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL, synced INTEGER, issues TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS memory(
  id TEXT PRIMARY KEY NOT NULL, project TEXT REFERENCES project(id),
  source TEXT NOT NULL, kind TEXT NOT NULL, native_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, current_hash TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS memory_by_scope ON memory(project,active);
CREATE TABLE IF NOT EXISTS revision(
  id TEXT PRIMARY KEY NOT NULL, memory_id TEXT NOT NULL REFERENCES memory(id),
  version TEXT, title TEXT NOT NULL, body TEXT NOT NULL, payload_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('candidate','confirmed','rejected','superseded')),
  created INTEGER NOT NULL, UNIQUE(memory_id,version)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_current ON revision(memory_id) WHERE state='confirmed';
CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON revision(memory_id) WHERE state='candidate';
CREATE INDEX IF NOT EXISTS history ON revision(memory_id,created);
CREATE TABLE IF NOT EXISTS evidence(
  revision_id TEXT NOT NULL REFERENCES revision(id), source TEXT NOT NULL,
  sid TEXT NOT NULL, mid TEXT NOT NULL DEFAULT '', role TEXT, digest TEXT,
  PRIMARY KEY(revision_id,source,sid,mid)
) STRICT;
CREATE INDEX IF NOT EXISTS reverse_evidence ON evidence(sid,mid,revision_id);
CREATE TABLE IF NOT EXISTS review_log(
  id INTEGER PRIMARY KEY, revision_id TEXT NOT NULL REFERENCES revision(id),
  action TEXT NOT NULL CHECK(action IN ('confirmed','rejected')), reviewed_at INTEGER NOT NULL
) STRICT;
-- A suggestion is not a new source revision. Human adoption is explicit.
CREATE TABLE IF NOT EXISTS assessment(
  revision_id TEXT PRIMARY KEY NOT NULL REFERENCES revision(id) ON DELETE CASCADE,
  payload_hash TEXT NOT NULL, scope TEXT, stamp TEXT NOT NULL UNIQUE,
  verdict TEXT NOT NULL CHECK(verdict IN ('rewrite','skip','check','duplicate')),
  reason TEXT NOT NULL, variants TEXT NOT NULL, created INTEGER NOT NULL,
  adopted TEXT CHECK(adopted IN ('rewrite','original'))
) STRICT;
-- The attached database can be rebuilt from the input sources.
CREATE TABLE IF NOT EXISTS idx.chat(
  id TEXT PRIMARY KEY NOT NULL, project TEXT NOT NULL, source TEXT NOT NULL,
  title TEXT NOT NULL, modified INTEGER NOT NULL, fingerprint TEXT NOT NULL,
  count INTEGER NOT NULL, file_stamp TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS idx.chat_scope ON chat(project,source,modified);
CREATE TABLE IF NOT EXISTS idx.message(
  id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, sent INTEGER NOT NULL, digest TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx.conversation ON message(chat_id,ordinal);
PRAGMA user_version=2;
PRAGMA idx.user_version=2;
-- Bind an unresolved batch to one concrete workspace. Preserve the original
-- scope for rescan/reversal; never promote an unassigned batch to global.
CREATE TABLE IF NOT EXISTS binding(
  origin TEXT PRIMARY KEY NOT NULL REFERENCES project(id),
  target TEXT NOT NULL REFERENCES project(id),
  CHECK(substr(origin,1,2)='u-' AND substr(target,1,2)='p-')
) STRICT;
CREATE TEMP VIEW scoped_chat AS
  SELECT c.id,coalesce(b.target,c.project) AS project,c.source,c.title,c.modified,c.count
  FROM idx.chat c LEFT JOIN binding b ON b.origin=c.project;
CREATE TEMP VIEW scoped_memory AS
  SELECT m.id,coalesce(b.target,m.project) AS project,m.source,m.kind,m.active
  FROM memory m LEFT JOIN binding b ON b.origin=m.project;

-- Provider metadata is optional so existing offline batches remain usable.
CREATE TABLE IF NOT EXISTS curator_result(
  revision_id TEXT PRIMARY KEY REFERENCES assessment(revision_id) ON DELETE CASCADE,
  provider TEXT NOT NULL, model TEXT NOT NULL, reason_en TEXT NOT NULL,
  related TEXT REFERENCES revision(id), conflict INTEGER NOT NULL CHECK(conflict IN (0,1))
) STRICT;
CREATE TABLE IF NOT EXISTS curator_settings(
  id INTEGER PRIMARY KEY CHECK(id=1), preferences TEXT NOT NULL
) STRICT;

-- Local edits are new candidates. Source text and evidence stay attached to every revision.
CREATE TABLE IF NOT EXISTS memory_edit(
  revision_id TEXT PRIMARY KEY REFERENCES revision(id),
  parent_id TEXT NOT NULL REFERENCES revision(id),
  variants TEXT NOT NULL
) STRICT;
-- When a project binding is removed, retain its local edits only in that project's history.
CREATE TABLE IF NOT EXISTS archived_edit(
  revision_id TEXT PRIMARY KEY REFERENCES memory_edit(revision_id),
  scope TEXT NOT NULL REFERENCES project(id)
) STRICT;
CREATE TABLE IF NOT EXISTS memory_type(
  revision_id TEXT PRIMARY KEY REFERENCES revision(id), category TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS memory_feedback(
  revision_id TEXT PRIMARY KEY REFERENCES revision(id), scope TEXT,
  value TEXT NOT NULL CHECK(value IN ('helpful','unhelpful','outdated')),
  rated INTEGER NOT NULL
) STRICT;

-- Keep the v0.1 single label as a migration source. New classifications are sets.
CREATE TABLE IF NOT EXISTS memory_tag(
  revision_id TEXT NOT NULL REFERENCES revision(id) ON DELETE CASCADE,
  tag TEXT NOT NULL, PRIMARY KEY(revision_id,tag)
) STRICT;
INSERT OR IGNORE INTO memory_tag SELECT revision_id,category FROM memory_type;
CREATE TABLE IF NOT EXISTS decision_detail(
  revision_id TEXT PRIMARY KEY REFERENCES revision(id), topic TEXT NOT NULL, stage TEXT NOT NULL,
  rationale TEXT NOT NULL, scope TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS independent_edit(
  revision_id TEXT PRIMARY KEY REFERENCES revision(id), reviewed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS copy_event(
  id INTEGER PRIMARY KEY, revision_id TEXT NOT NULL REFERENCES revision(id),scope TEXT,copied INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS copied_per_revision ON copy_event(revision_id,copied);

CREATE TABLE IF NOT EXISTS review_batch(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL,model TEXT NOT NULL, scope TEXT, started INTEGER NOT NULL,
  ended INTEGER,total INTEGER NOT NULL,phase TEXT NOT NULL,error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS batch_entry(
  batch_id TEXT NOT NULL REFERENCES review_batch(id),revision_id TEXT NOT NULL REFERENCES revision(id),
  current_id TEXT NOT NULL REFERENCES revision(id),scope TEXT,verdict TEXT NOT NULL,
  PRIMARY KEY(batch_id,revision_id)
) STRICT;
CREATE INDEX IF NOT EXISTS batch_by_candidate ON batch_entry(current_id);
CREATE INDEX IF NOT EXISTS batch_by_origin ON batch_entry(revision_id);
-- A second opinion retains the source revision, evidence and review status.
-- The previous suggestion belongs to its original batch and is read-only.
CREATE TABLE IF NOT EXISTS assessment_history(
  batch_id TEXT NOT NULL, revision_id TEXT NOT NULL, next_batch TEXT NOT NULL REFERENCES review_batch(id),
  scope TEXT, snapshot TEXT NOT NULL,
  PRIMARY KEY(batch_id,revision_id), UNIQUE(next_batch,revision_id),
  FOREIGN KEY(batch_id,revision_id) REFERENCES batch_entry(batch_id,revision_id)
) STRICT;
CREATE TABLE IF NOT EXISTS assessment_strategy(
  revision_id TEXT PRIMARY KEY REFERENCES assessment(revision_id) ON DELETE CASCADE,
  strategy TEXT NOT NULL
) STRICT;
-- Pre-batch imports have no trustworthy run boundaries. Report them once as a legacy group.
INSERT OR IGNORE INTO review_batch
  SELECT 'legacy','offline','', '*',min(created),max(created),count(*),'finished',NULL
  FROM assessment a WHERE NOT EXISTS(SELECT 1 FROM batch_entry b WHERE b.revision_id=a.revision_id) HAVING count(*)>0;
INSERT OR IGNORE INTO batch_entry
  SELECT 'legacy',a.revision_id,a.revision_id,a.scope,CASE WHEN c.conflict=1 THEN 'conflict' ELSE a.verdict END
  FROM assessment a LEFT JOIN curator_result c ON c.revision_id=a.revision_id
  WHERE NOT EXISTS(SELECT 1 FROM batch_entry b WHERE b.revision_id=a.revision_id);

-- Account-specific records with the same native ID can disagree.
CREATE TABLE IF NOT EXISTS source_variant(
  memory_id TEXT PRIMARY KEY REFERENCES memory(id), fingerprint TEXT NOT NULL,
  selected INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS variant_group ON source_variant(fingerprint);
CREATE TABLE IF NOT EXISTS delivery_event(
  id TEXT PRIMARY KEY, project TEXT REFERENCES project(id), channel TEXT NOT NULL,
  matches INTEGER NOT NULL, emitted INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS delivery_item(
  event_id TEXT NOT NULL REFERENCES delivery_event(id), revision_id TEXT NOT NULL REFERENCES revision(id),
  scope TEXT, PRIMARY KEY(event_id,revision_id)
) STRICT;
CREATE INDEX IF NOT EXISTS delivered_per_revision ON delivery_item(revision_id,scope);
CREATE TABLE IF NOT EXISTS proposal_origin(
  memory_id TEXT PRIMARY KEY REFERENCES memory(id), channel TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pinned_project(project TEXT PRIMARY KEY REFERENCES project(id)) STRICT;
