-- Staff who stopped working here are set inactive instead of deleted (their history stays).
ALTER TABLE "Worker" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
