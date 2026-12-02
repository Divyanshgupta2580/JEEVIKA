import { spawnSync } from "node:child_process";
import type { Plugin } from "vite";
import { validateReleaseRevision } from "../packages/shared/release-revision";

function git(...args: string[]) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function buildRevision(): string | null {
  const supplied =
    process.env.VERCEL_GIT_COMMIT_SHA ??
    process.env.CF_PAGES_COMMIT_SHA ??
    process.env.BUILD_REVISION;
  const checkout = validateReleaseRevision(git("rev-parse", "HEAD"));
  if (!checkout) return validateReleaseRevision(supplied);
  if (git("status", "--porcelain") !== "") return null;
  return supplied === undefined || supplied === checkout ? checkout : null;
}

export function releaseMetadata(): Plugin {
  const revision = buildRevision();
  return {
    name: "jeevika-release-metadata",
    transformIndexHtml() {
      return revision
        ? [
            {
              tag: "meta",
              attrs: { name: "jeevika-build-revision", content: revision },
              injectTo: "head",
            },
          ]
        : [];
    },
  };
}
