import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const ARBIO_SOURCE_REPO = "https://github.com/Namainchick/arbio-bbh-2026";
export const EXPECTED_COMMIT_PREFIX = "a7b2133";
export const NO_GIT_COMMIT_MARKER = "unverified-no-git";

/**
 * Verifies the Arbio source directory is pinned to the expected git commit
 * when a `.git` entry exists inside `sourceDir`.
 * Returns the resolved HEAD hash when `.git` exists, or `"unverified-no-git"` otherwise
 * (length >= 7 to satisfy `ArbioFixtures.source.commit`).
 */
export function verifyPinnedCommit(
  sourceDir: string,
  expectedPrefix: string = EXPECTED_COMMIT_PREFIX,
): string {
  const gitEntry = path.join(sourceDir, ".git");
  if (!fs.existsSync(gitEntry)) {
    return NO_GIT_COMMIT_MARKER;
  }

  let head: string;
  try {
    head = execFileSync("git", ["-C", sourceDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to read git HEAD for source directory "${sourceDir}": ${detail}`,
    );
  }

  if (!head.startsWith(expectedPrefix)) {
    throw new Error(
      `Pinned commit mismatch in "${sourceDir}": expected HEAD starting with "${expectedPrefix}", got "${head}".`,
    );
  }

  return head;
}
