CREATE TABLE quality_samples (
  id TEXT PRIMARY KEY,
  received INTEGER NOT NULL,
  lane TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX quality_time ON quality_samples(received);
CREATE INDEX quality_lane ON quality_samples(lane, received);

CREATE TABLE quality_daily (
  day TEXT NOT NULL, build TEXT NOT NULL, mode TEXT NOT NULL,
  operation TEXT NOT NULL, result TEXT NOT NULL, n INTEGER NOT NULL, ms INTEGER NOT NULL,
  PRIMARY KEY(day, build, mode, operation, result)
) WITHOUT ROWID;

-- Retried submissions never fire this trigger. Only the preselected cohort contributes.
CREATE TRIGGER quality_rollup AFTER INSERT ON quality_samples WHEN NEW.lane='random'
BEGIN
  INSERT INTO quality_daily(day,build,mode,operation,result,n,ms)
  SELECT date(NEW.received/1000,'unixepoch'),json_extract(NEW.payload,'$.build'),
    json_extract(NEW.payload,'$.mode'),json_extract(value,'$.operation'),
    json_extract(value,'$.result'),1,json_extract(value,'$.duration')*100
  FROM json_each(NEW.payload,'$.spans') WHERE true
  ON CONFLICT(day,build,mode,operation,result) DO UPDATE SET n=n+1,ms=ms+excluded.ms;
END;
