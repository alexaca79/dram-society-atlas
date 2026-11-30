CREATE TABLE catalog_entities (
  kind TEXT NOT NULL CHECK (kind IN ('member', 'distillery', 'brand', 'organization')),
  id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  PRIMARY KEY (kind, id),
  UNIQUE (kind, name_key)
);
INSERT INTO catalog_entities SELECT kind,id,name_key,data FROM catalog;
DROP TABLE catalog;
ALTER TABLE catalog_entities RENAME TO catalog;
