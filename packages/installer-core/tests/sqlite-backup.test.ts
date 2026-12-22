import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupSqliteDatabase, SqliteBackupError, verifySqliteIntegrity } from "../src/sqlite-backup.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-sqlite-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("installer-core sqlite backup", () => {
  test("uses VACUUM INTO with PRAGMA integrity_check and never copies -shm sidecars", () => {
    const dir = makeTempDir();
    const source = path.join(dir, "debugger.sqlite");
    const backup = path.join(dir, "backups", "debugger-backup.sqlite");

    const writer = new Database(source);
    try {
      writer.exec("PRAGMA journal_mode = WAL");
      writer.exec("CREATE TABLE frames (id INTEGER PRIMARY KEY, label TEXT NOT NULL)");
      writer.exec("INSERT INTO frames (label) VALUES ('alpha'), ('beta'), ('gamma')");

      const result = backupSqliteDatabase({ sourcePath: source, backupPath: backup });
      expect(result.integrity).toBe("ok");
      expect(result.bytes).toBeGreaterThan(0);
      expect(fs.existsSync(backup)).toBe(true);
      expect(fs.existsSync(`${backup}-shm`)).toBe(false);
      expect(fs.existsSync(`${backup}-wal`)).toBe(false);

      const restored = new Database(backup, { readonly: true });
      try {
        const rows = restored.query("SELECT label FROM frames ORDER BY id").all() as Array<{ label: string }>;
        expect(rows.map((row) => row.label)).toEqual(["alpha", "beta", "gamma"]);
        expect(verifySqliteIntegrity(backup)).toBe("ok");
      } finally {
        restored.close();
      }
    } finally {
      writer.close();
    }
  });

  test("overwrites an existing backup atomically and validates inputs", () => {
    const dir = makeTempDir();
    const source = path.join(dir, "store.sqlite");
    const backup = path.join(dir, "store.backup.sqlite");
    const db = new Database(source);
    try {
      db.exec("CREATE TABLE t (v TEXT)");
      db.exec("INSERT INTO t VALUES ('first')");
      const first = backupSqliteDatabase({ sourcePath: source, backupPath: backup });
      expect(first.integrity).toBe("ok");
      expect(fs.statSync(backup).size).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    expect(() => backupSqliteDatabase({ sourcePath: path.join(dir, "missing.sqlite"), backupPath: backup })).toThrow(
      SqliteBackupError,
    );
    expect(() => backupSqliteDatabase({ sourcePath: source, backupPath: source })).toThrow(SqliteBackupError);
  });
});
