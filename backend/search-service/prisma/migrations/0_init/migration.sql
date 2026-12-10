-- extensions: accent-insensitive text, trigram similarity, distances on the earth
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS cube;
CREATE EXTENSION IF NOT EXISTS earthdistance;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "search_documents" (
    "profile_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "service_names" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "services" JSONB NOT NULL DEFAULT '[]',
    "cities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rating_avg" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rating_count" INTEGER NOT NULL DEFAULT 0,
    "price_min" DOUBLE PRECISION,
    "price_max" DOUBLE PRECISION,
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Casablanca',
    "sponsored" BOOLEAN NOT NULL DEFAULT false,
    "search_vector" tsvector,
    "indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_documents_pkey" PRIMARY KEY ("profile_id")
);

-- CreateTable
CREATE TABLE "search_locations" (
    "id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "city" TEXT,

    CONSTRAINT "search_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_hours" (
    "id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "opens_at" TIME(0) NOT NULL,
    "closes_at" TIME(0) NOT NULL,

    CONSTRAINT "search_hours_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "search_locations_profile_id_idx" ON "search_locations"("profile_id");

-- CreateIndex
CREATE INDEX "search_hours_profile_id_day_of_week_idx" ON "search_hours"("profile_id", "day_of_week");

-- AddForeignKey
ALTER TABLE "search_locations" ADD CONSTRAINT "search_locations_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "search_documents"("profile_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_hours" ADD CONSTRAINT "search_hours_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "search_documents"("profile_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- unaccent() is only STABLE; this wrapper lets indexes use it ("dégradé" matches "degrade")
CREATE FUNCTION immutable_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent', $1) $$;

CREATE INDEX "search_documents_vector_idx" ON "search_documents" USING gin ("search_vector");
CREATE INDEX "search_documents_name_trgm_idx" ON "search_documents" USING gin (immutable_unaccent(lower("name")) gin_trgm_ops);
CREATE INDEX "search_documents_tags_idx" ON "search_documents" USING gin ("tags");
CREATE INDEX "search_locations_earth_idx" ON "search_locations" USING gist (ll_to_earth("lat", "lon"));
