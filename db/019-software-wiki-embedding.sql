ALTER TABLE software ADD COLUMN "wikiEmbedding" bytea
  CHECK (octet_length("wikiEmbedding") = 4096),
  ADD COLUMN "wikiEmbeddingModel" text NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION invalidate_software_wiki() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."wikiScenario" := '';
  NEW."wikiEmbedding" := NULL;
  NEW."wikiEmbeddingModel" := '';
  NEW."wikiRevision" := gen_random_uuid();
  RETURN NEW;
END;
$$;
