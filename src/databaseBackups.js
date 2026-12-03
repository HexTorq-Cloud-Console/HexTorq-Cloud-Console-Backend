import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const backupRoot = process.env.DATABASE_BACKUP_ROOT || '/home/mohan/.config/htop/mohan/.bak_dbs';
const subscribers = new Map();
const retentionMs = 30 * 24 * 60 * 60 * 1000;

function safePart(value) {
  return String(value || 'client').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'client';
}

function clientFolder(client) {
  return path.join(backupRoot, `${safePart(client.name)}-${client.id}`);
}

function serializeBackup(backup) {
  return {
    id: backup.id,
    clientId: backup.clientId,
    requestedBy: backup.requestedBy,
    status: backup.status,
    archiveName: backup.archiveName,
    archiveSizeBytes: backup.archiveSizeBytes,
    totalDatabases: backup.totalDatabases,
    completedDatabases: backup.completedDatabases,
    failedDatabases: backup.failedDatabases,
    failureReason: backup.failureReason,
    startedAt: backup.startedAt,
    completedAt: backup.completedAt,
    createdAt: backup.createdAt,
    items: (backup.items || []).map((item) => ({
      id: item.id,
      accessId: item.accessId,
      label: item.label,
      databaseName: item.databaseName,
      status: item.status,
      message: item.message,
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      durationMs: item.durationMs,
      sizeBytes: item.sizeBytes,
    })),
  };
}

function emit(backup) {
  const listeners = subscribers.get(backup.id);
  if (!listeners) return;
  const payload = `event: progress\ndata: ${JSON.stringify(serializeBackup(backup))}\n\n`;
  for (const response of listeners) response.write(payload);
  if (['SUCCESS', 'PARTIAL', 'FAILED'].includes(backup.status)) {
    for (const response of listeners) response.end();
    subscribers.delete(backup.id);
  }
}

async function refresh(prisma, id) {
  return prisma.databaseBackup.findUnique({ where: { id }, include: { items: { orderBy: { createdAt: 'asc' } } } });
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr.trim() || `${command} exited with code ${code}`)));
  });
}

async function dumpOne(access, databaseName, outputFile, decryptPassword) {
  const password = decryptPassword(access.passwordEncrypted);
  // A single credential can serve several databases. Always use the selected
  // target, never the credential's optional/default maintenance database.
  const args = ['--no-password', '--format=plain', '--host', access.host, '--port', String(access.port), '--username', access.username, '--dbname', databaseName, '--file', outputFile];
  const env = { ...process.env, PGPASSWORD: password, PGSSLMODE: String(access.sslMode || 'prefer').toLowerCase() };
  delete env.PGDATABASE;
  delete env.PGSERVICE;
  await runCommand('pg_dump', args, { env });
}

async function runBackup({ prisma, backupId, decryptPassword }) {
  const backup = await refresh(prisma, backupId);
  if (!backup) return;
  const client = await prisma.client.findUnique({ where: { id: backup.clientId } });
  const directory = clientFolder(client);
  const workDirectory = path.join(directory, `.work-${backup.id}`);
  await fs.mkdir(workDirectory, { recursive: true, mode: 0o700 });
  await prisma.databaseBackup.update({ where: { id: backupId }, data: { status: 'RUNNING' } });
  emit(await refresh(prisma, backupId));

  const sqlFiles = [];
  for (const item of backup.items) {
    const startedAt = new Date();
    await prisma.databaseBackupItem.update({ where: { id: item.id }, data: { status: 'RUNNING', startedAt } });
    emit(await refresh(prisma, backupId));
    try {
      const filename = `${safePart(item.label)}-${safePart(item.databaseName)}-${item.id.slice(-8)}.sql`;
      const outputFile = path.join(workDirectory, filename);
      const access = await prisma.clientAccess.findUnique({ where: { id: item.accessId } });
      if (!access) throw new Error('Database credential no longer exists');
      await dumpOne(access, item.databaseName, outputFile, decryptPassword);
      sqlFiles.push(outputFile);
      const dumpSize = await fs.stat(outputFile);
      await prisma.databaseBackupItem.update({ where: { id: item.id }, data: { status: 'SUCCESS', message: 'Database dump completed', completedAt: new Date(), durationMs: Date.now() - startedAt.getTime(), sizeBytes: dumpSize.size } });
      await prisma.databaseBackup.update({ where: { id: backupId }, data: { completedDatabases: { increment: 1 } } });
    } catch (error) {
      await prisma.databaseBackupItem.update({ where: { id: item.id }, data: { status: 'FAILED', message: String(error.message || 'Database dump failed').slice(0, 1000), completedAt: new Date(), durationMs: Date.now() - startedAt.getTime() } });
      await prisma.databaseBackup.update({ where: { id: backupId }, data: { failedDatabases: { increment: 1 } } });
    }
    emit(await refresh(prisma, backupId));
  }

  const finalName = `database-backup-${safePart(client.name)}-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
  const archivePath = path.join(directory, finalName);
  try {
    if (sqlFiles.length) {
      await runCommand('zip', ['-q', '-j', archivePath, ...sqlFiles]);
      const archiveSize = await fs.stat(archivePath);
      await prisma.databaseBackup.update({ where: { id: backupId }, data: { archiveName: finalName, archivePath, archiveSizeBytes: archiveSize.size, status: sqlFiles.length === backup.items.length ? 'SUCCESS' : 'PARTIAL', completedAt: new Date() } });
    } else {
      await prisma.databaseBackup.update({ where: { id: backupId }, data: { status: 'FAILED', failureReason: 'All database dumps failed', completedAt: new Date() } });
    }
  } catch (error) {
    await prisma.databaseBackup.update({ where: { id: backupId }, data: { status: 'FAILED', failureReason: String(error.message || 'Unable to create ZIP archive').slice(0, 1000), completedAt: new Date() } });
  } finally {
    await fs.rm(workDirectory, { recursive: true, force: true });
  }
  emit(await refresh(prisma, backupId));
}

export async function cleanupDatabaseBackups(prisma) {
  const cutoff = new Date(Date.now() - retentionMs);
  const expired = await prisma.databaseBackup.findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true, archivePath: true } });
  for (const backup of expired) {
    if (backup.archivePath) await fs.rm(backup.archivePath, { force: true }).catch(() => {});
    await prisma.databaseBackup.delete({ where: { id: backup.id } }).catch(() => {});
  }
}

export async function createDatabaseBackup({ prisma, clientId, requestedBy, databases, decryptPassword }) {
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client || !client.databaseBackupEnabled) throw new Error('Database backup is not enabled for this client');
  const active = await prisma.databaseBackup.findFirst({ where: { clientId, status: { in: ['QUEUED', 'RUNNING'] } } });
  if (active) throw new Error('A database backup is already running for this client');
  const accessIds = [...new Set(databases.map((database) => database.accessId))];
  const accesses = await prisma.clientAccess.findMany({ where: { id: { in: accessIds }, clientId, type: 'DATABASE', enabled: true, databaseBackupEnabled: true }, orderBy: { label: 'asc' } });
  const accessById = new Map(accesses.map((access) => [access.id, access]));
  const targets = databases.filter((database) => accessById.get(database.accessId)?.databaseBackupDatabases.includes(database.databaseName));
  if (!accesses.length || targets.length !== databases.length) throw new Error('One or more selected databases are not enabled for backup');
  const backup = await prisma.databaseBackup.create({ data: { clientId, requestedBy, totalDatabases: targets.length, items: { create: targets.map((database) => ({ accessId: database.accessId, label: `${accessById.get(database.accessId).label} - ${database.databaseName}`, databaseName: database.databaseName })) } }, include: { items: { orderBy: { createdAt: 'asc' } } } });
  void runBackup({ prisma, backupId: backup.id, decryptPassword }).catch(async (error) => {
    await prisma.databaseBackup.update({ where: { id: backup.id }, data: { status: 'FAILED', failureReason: String(error.message || 'Backup failed').slice(0, 1000), completedAt: new Date() } }).catch(() => {});
    emit(await refresh(prisma, backup.id));
  });
  return serializeBackup(backup);
}

export async function listDatabaseBackups(prisma, clientId) {
  return (await prisma.databaseBackup.findMany({ where: { clientId }, include: { items: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'desc' }, take: 50 })).map(serializeBackup);
}

export async function getDatabaseBackup(prisma, id, clientId) {
  const backup = await prisma.databaseBackup.findFirst({ where: { id, clientId }, include: { items: { orderBy: { createdAt: 'asc' } } } });
  return backup ? serializeBackup(backup) : null;
}

export function subscribeDatabaseBackup(id, response) {
  if (!subscribers.has(id)) subscribers.set(id, new Set());
  subscribers.get(id).add(response);
  response.on('close', () => subscribers.get(id)?.delete(response));
}

export async function getDatabaseBackupFile(prisma, id, clientId) {
  return prisma.databaseBackup.findFirst({ where: { id, clientId }, select: { archiveName: true, archivePath: true, status: true } });
}
