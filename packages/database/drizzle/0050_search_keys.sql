-- Comes with PostgreSQL, like pg_trgm
CREATE EXTENSION IF NOT EXISTS unaccent;
--> statement-breakpoint
-- A text as the search compares it: lower case, no accents, "and" for &, and
-- the gap for other punctuation. IMMUTABLE so it can be indexed, which holds
-- because the dictionary is named. Its schema is too, for a restored dump, and
-- looked up, since an extension that was there already can be in any.
DO $do$ BEGIN
  EXECUTE format($create$
    CREATE OR REPLACE FUNCTION search_words(value text, gap text) RETURNS text AS $fn$
      SELECT btrim(regexp_replace(regexp_replace(
        lower(%1$I.unaccent('%1$I.unaccent'::regdictionary, replace(value, '&', ' and '))),
        '[][!"#$%%()*+,./:;<=>?@\\^_`{|}~''´‘’“”«»¡¿·•…‐‑–—-]+', gap, 'g'), '\s+', ' ', 'g'))
    $fn$ LANGUAGE sql IMMUTABLE PARALLEL SAFE
  $create$, (
    SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'unaccent'
  ));
END $do$;
--> statement-breakpoint
-- Each form of an item's or a person's names on its own line, so "X-Men" is
-- found as "x men" and as "xmen", and a LIKE can tell where a name starts.
CREATE OR REPLACE FUNCTION search_key(name text, other_name text) RETURNS text AS $$
DECLARE
  line text;
  key text := E'\n';
BEGIN
  FOREACH line IN ARRAY ARRAY[
    public.search_words(name, ' '), public.search_words(name, ''),
    public.search_words(other_name, ' '), public.search_words(other_name, '')
  ] LOOP
    IF line <> '' AND strpos(key, E'\n' || line || E'\n') = 0 THEN
      key := key || line || E'\n';
    END IF;
  END LOOP;
  RETURN key;
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;
--> statement-breakpoint
CREATE INDEX "items_search_key_idx" ON "items" USING gin (search_key("name", "original_title") gin_trgm_ops) WHERE "items"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "people_search_key_idx" ON "people" USING gin (search_key("name", NULL) gin_trgm_ops);
--> statement-breakpoint
-- An index on an expression has no statistics until the next ANALYZE
ANALYZE "items";--> statement-breakpoint
ANALYZE "people";
