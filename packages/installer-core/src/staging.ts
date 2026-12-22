/**
 * Atomic sibling staging for plugin/panel directory swaps.
 *
 * Files are written into a stage directory beside (and never inside) the watched destination.
 * The swap renames the existing destination aside, renames the stage into place, and restores the
 * previous destination if the swap fails (for example EBUSY/EPERM from a watcher holding handles).
 */
import fs from "node:fs";
import path from "node:path";
import { PathAllowlistError, assertSafeRelativePath, isPathWithin } from "./path-allowlist.ts";

export interface StagedFile {
  readonly relativePath: string;
  /** Copy an existing file into the staged tree. */
  readonly sourcePath?: string;
  /** Or write literal content into the staged tree. Takes precedence over sourcePath. */
  readonly content?: string | Uint8Array;
}

export interface AtomicStageOptions {
  readonly targetDir: string;
  readonly files: readonly StagedFile[];
  /** Directory in which to create the stage/backup siblings. Defaults to the target's parent. */
  readonly stageParentDir?: string;
  /** Sibling prefix; default ".moore-stage". */
  readonly prefix?: string;
  /** Injectable rename used only for the final stage -> target swap (for failure tests). */
  readonly renameSync?: (oldPath: string, newPath: string) => void;
  /** Keep the previous target as a backup sibling instead of deleting it after the swap. */
  readonly keepBackup?: boolean;
  readonly pid?: number;
  readonly now?: () => number;
}

export interface AtomicStageResult {
  readonly targetDir: string;
  readonly stageDir: string;
  readonly backupDir?: string;
  readonly swapped: boolean;
  readonly filesWritten: number;
}

let sequence = 0;

function uniqueSuffix(pid: number, now: () => number): string {
  sequence += 1;
  return `${pid}-${now()}-${sequence}`;
}

/** Write staged files into a fresh sibling directory without touching the target. */
export function createSiblingStage(options: AtomicStageOptions): { stageDir: string; filesWritten: number } {
  const targetDir = path.resolve(options.targetDir);
  const defaultParent = path.dirname(targetDir);
  const stageParentDir = path.resolve(options.stageParentDir ?? defaultParent);
  if (isPathWithin(targetDir, stageParentDir)) {
    throw new PathAllowlistError(
      "STAGE_INSIDE_TARGET",
      `Stage parent ${stageParentDir} must not be inside target ${targetDir}`,
    );
  }
  fs.mkdirSync(stageParentDir, { recursive: true });
  const prefix = (options.prefix ?? ".moore-stage").replace(/[\\/]/g, "_");
  const pid = options.pid ?? process.pid;
  const now = options.now ?? (() => Date.now());
  const stageDir = path.join(stageParentDir, `${prefix}-${uniqueSuffix(pid, now)}`);
  fs.mkdirSync(stageDir, { recursive: false });
  let filesWritten = 0;
  try {
    for (const file of options.files) {
      const relative = assertSafeRelativePath(file.relativePath);
      const destination = path.resolve(stageDir, relative);
      if (!isPathWithin(stageDir, destination)) {
        throw new PathAllowlistError("PATH_OUTSIDE_STAGE", `Staged file escapes stage: ${relative}`);
      }
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      if (file.content !== undefined) {
        fs.writeFileSync(destination, file.content);
      } else if (file.sourcePath !== undefined) {
        fs.copyFileSync(file.sourcePath, destination);
      } else {
        throw new Error(`Staged file ${relative} has neither content nor sourcePath`);
      }
      filesWritten += 1;
    }
  } catch (error) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw error;
  }
  return { stageDir, filesWritten };
}

/**
 * Stage a directory beside the target and atomically swap it into place with rollback.
 * Throws on failure after restoring the original target and cleaning the stage directory.
 */
export function atomicStageDirectory(options: AtomicStageOptions): AtomicStageResult {
  const targetDir = path.resolve(options.targetDir);
  const now = options.now ?? (() => Date.now());
  const pid = options.pid ?? process.pid;
  const prefix = (options.prefix ?? ".moore-stage").replace(/[\\/]/g, "_");
  const stageParentDir = path.resolve(options.stageParentDir ?? path.dirname(targetDir));
  const { stageDir, filesWritten } = createSiblingStage({ ...options, stageParentDir });

  const targetExists = fs.existsSync(targetDir);
  if (targetExists && !fs.statSync(targetDir).isDirectory()) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw new Error(`Target ${targetDir} exists and is not a directory`);
  }

  const swapRename = options.renameSync ?? fs.renameSync;
  let backupDir: string | undefined;
  if (targetExists) {
    backupDir = path.join(stageParentDir, `.${path.basename(targetDir)}.old-${uniqueSuffix(pid, now)}`);
    try {
      fs.renameSync(targetDir, backupDir);
    } catch (error) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      throw error;
    }
  }

  try {
    swapRename(stageDir, targetDir);
  } catch (error) {
    if (backupDir && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch {
        // Leave backupDir in place if restore fails; the original error still surfaces.
      }
    }
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
    throw error;
  }

  if (backupDir) {
    if (options.keepBackup) {
      return { targetDir, stageDir, backupDir, swapped: true, filesWritten };
    }
    fs.rmSync(backupDir, { recursive: true, force: true });
  }
  return { targetDir, stageDir, swapped: true, filesWritten };
}
