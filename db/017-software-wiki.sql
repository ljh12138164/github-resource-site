ALTER TABLE software ADD COLUMN "wikiScenario" text NOT NULL DEFAULT '',
  ADD COLUMN "wikiRevision" uuid NOT NULL DEFAULT gen_random_uuid();

CREATE FUNCTION invalidate_software_wiki() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."wikiScenario" := '';
  NEW."wikiRevision" := gen_random_uuid();
  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_software_wiki BEFORE UPDATE ON software
FOR EACH ROW WHEN (
  (NEW.name, NEW.summary, NEW.description, NEW.category, NEW.platform, NEW.tags, NEW.readme, NEW."aiSummary")
  IS DISTINCT FROM
  (OLD.name, OLD.summary, OLD.description, OLD.category, OLD.platform, OLD.tags, OLD.readme, OLD."aiSummary")
) EXECUTE FUNCTION invalidate_software_wiki();
