-- Database backup controls and history.
CREATE TYPE "DatabaseBackupStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED');
CREATE TYPE "DatabaseBackupItemStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCESS', 'FAILED');

ALTER TABLE "Client" ADD COLUMN "databaseBackupEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ClientAccess" ADD COLUMN "databaseBackupEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "DatabaseBackup" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "requestedBy" TEXT,
    "status" "DatabaseBackupStatus" NOT NULL DEFAULT 'QUEUED',
    "archiveName" TEXT,
    "archivePath" TEXT,
    "totalDatabases" INTEGER NOT NULL DEFAULT 0,
    "completedDatabases" INTEGER NOT NULL DEFAULT 0,
    "failedDatabases" INTEGER NOT NULL DEFAULT 0,
    "failureReason" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DatabaseBackup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DatabaseBackupItem" (
    "id" TEXT NOT NULL,
    "backupId" TEXT NOT NULL,
    "accessId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "databaseName" TEXT NOT NULL,
    "status" "DatabaseBackupItemStatus" NOT NULL DEFAULT 'QUEUED',
    "message" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DatabaseBackupItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DatabaseBackup_clientId_createdAt_idx" ON "DatabaseBackup"("clientId", "createdAt");
CREATE INDEX "DatabaseBackup_status_createdAt_idx" ON "DatabaseBackup"("status", "createdAt");
CREATE INDEX "DatabaseBackupItem_backupId_createdAt_idx" ON "DatabaseBackupItem"("backupId", "createdAt");
CREATE INDEX "DatabaseBackupItem_accessId_idx" ON "DatabaseBackupItem"("accessId");

ALTER TABLE "DatabaseBackup" ADD CONSTRAINT "DatabaseBackup_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DatabaseBackupItem" ADD CONSTRAINT "DatabaseBackupItem_backupId_fkey"
  FOREIGN KEY ("backupId") REFERENCES "DatabaseBackup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DatabaseBackupItem" ADD CONSTRAINT "DatabaseBackupItem_accessId_fkey"
  FOREIGN KEY ("accessId") REFERENCES "ClientAccess"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
