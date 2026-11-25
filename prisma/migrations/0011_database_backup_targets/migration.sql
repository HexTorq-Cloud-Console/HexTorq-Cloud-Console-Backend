ALTER TABLE "ClientAccess" ADD COLUMN "databaseBackupDatabases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
