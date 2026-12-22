/**
 * Safe SQLite backups using `VACUUM INTO` followed by `PRAGMA integrity_check`.
 *
 * Never copies `-shm`/`-wal` sidecar files; SQLite itself produces a consistent standalone database.
 */
import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";

export interface SqliteBackupOptions {
  readonly sourcePath: string;
  readonly backupPath: string;
}

export interface SqliteBackupResult {
  readonly sourcePath: string;
  readonly backupPath: string;
  readonly integrity: string;
  readonly bytes: number;
}

export class SqliteBackupError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "SqliteBackupError";
    this.code = code;
  }
}

let tempCounter = 0;

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

/** Run `PRAGMA integrity_check` on a database and return its verdict (normally "ok"). */
export function verifySqliteIntegrity(dbPath: string): string {
  const resolved = path.resolve(dbPath);
  let db: Database | undefined;
  try {
    db = new Database(resolved, { readonly: true });
    const rows = db.query("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
    const verdict = rows
      .map((row) => String(Object.values(row)[0] ?? ""))
      .filter((value) => value.length > 0)
      .join("; ");
    return verdict || "unknown";
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close failures
    }
  }
}

/**
 * Back up `sourcePath` into `backupPath` with `VACUUM INTO` and verify the copy's integrity.
 * The backup is written to a temporary sibling and atomically renamed into place.
 */
export function backupSqliteDatabase(options: SqliteBackupOptions): SqliteBackupResult {
  const sourcePath = path.resolve(options.sourcePath);
  const backupPath = path.resolve(options.backupPath);
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
    throw new SqliteBackupError("SOURCE_NOT_FOUND", `SQLite source database not found: ${sourcePath}`);
  }
  if (sourcePath === backupPath) {
    throw new SqliteBackupError("SAME_PATH", "Backup destination must differ from the source database");
  }

  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  tempCounter += 1;
  const tempPath = path.join(
    path.dirname(backupPath),
    `.${path.basename(backupPath)}.vacuum-${process.pid}-${Date.now()}-${tempCounter}`,
  );
  fs.rmSync(tempPath, { force: true });

  let sourceDb: Database | undefined;
  try {
    sourceDb = new Database(sourcePath);
    // VACUUM INTO reads through the active connection (including committed WAL frames) and writes
    // a fresh, fully self-contained database file; no -shm/-wal companion is copied.
    sourceDb.exec(`VACUUM INTO '${escapeSqlString(tempPath)}'`);
    sourceDb.close();
    sourceDb = undefined;

    const integrity = verifySqliteIntegrity(tempPath);
    if (integrity !== "ok") {
      throw new SqliteBackupError(
        "INTEGRITY_CHECK_FAILED",
        `Backup integrity_check failed for ${backupPath}: ${integrity}`,
      );
    }

    fs.rmSync(backupPath, { force: true });
    fs.renameSync(tempPath, backupPath);
    const bytes = fs.statSync(backupPath).size;
    return { sourcePath, backupPath, integrity, bytes };
  } catch (error) {
    try {
      sourceDb?.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
}
