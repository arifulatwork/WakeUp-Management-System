-- Products for "all countries" can now list countries that are excluded ("all except Spain, Italy").
-- Additive only: existing products get an empty list, so nothing changes for them.
ALTER TABLE "Product" ADD COLUMN "excludedCountries" TEXT[] DEFAULT ARRAY[]::TEXT[];
UPDATE "Product" SET "excludedCountries" = ARRAY[]::TEXT[] WHERE "excludedCountries" IS NULL;
ALTER TABLE "Product" ALTER COLUMN "excludedCountries" SET NOT NULL;
