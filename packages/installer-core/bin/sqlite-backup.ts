#!/usr/bin/env bun
/**
 * CLI wrapper for backupSqliteDatabase: VACUUM INTO a destination and verify PRAGMA integrity_check.
 *
 * Usage: bun packages/installer-core/bin/sqlite-backup.ts --source <db> --destination <backup>
 */
import { backupSqliteDatabase } from "../src/sqlite-backup.ts";

function argValue(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  const value = argv[idx + 1];
  return value && !value.startsWith("-") ? value : undefined;
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("Usage: bun sqlite-backup.ts --source <db> --destination <backup>");
  process.exit(0);
}
const source = argValue(argv, "--source") ?? argValue(argv, "--database");
const destination = argValue(argv, "--destination") ?? argValue(argv, "--backup");
if (!source || !destination) {
  console.error("sqlite-backup: --source and --destination are required");
  process.exit(2);
}

try {
  const result = backupSqliteDatabase({ sourcePath: source, backupPath: destination });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(`sqlite-backup: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
