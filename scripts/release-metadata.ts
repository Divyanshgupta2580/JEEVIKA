import { spawnSync } from "node:child_process";
import type { Plugin } from "vite";
import { clinicalSchemaTarget } from "../packages/shared/clinical-migrations";
import {
  apiCompatibility,
  validateReleaseRevision,
} from "../packages/shared/release-revision";

const preservedUserPrefixes = [".covexcode/"];

function git(...args: string[]) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

export function isReleaseWorktreeClean(
  trackedStatus: string | null,
  untrackedNullSeparated: string | null,
): boolean {
  if (trackedStatus === null || untrackedNullSeparated === null) return false;
  if (trackedStatus.trim().length > 0) return false;
  const untracked = untrackedNullSeparated.split("\0").filter(Boolean);
  return untracked.every((entry) =>
    preservedUserPrefixes.some(
      (prefix) => entry === prefix.slice(0, -1) || entry.startsWith(prefix),
    ),
  );
}

export function buildRevision(
  runGit: (...args: string[]) => string | null = git,
): string | null {
  const supplied =
    process.env.VERCEL_GIT_COMMIT_SHA ??
    process.env.CF_PAGES_COMMIT_SHA ??
    process.env.BUILD_REVISION;
  const checkout = validateReleaseRevision(runGit("rev-parse", "HEAD")?.trim());
  if (!checkout) return validateReleaseRevision(supplied);
  const trackedStatus = runGit(
    "status",
    "--porcelain=v1",
    "--untracked-files=no",
  );
  const untracked = runGit("ls-files", "--others", "--exclude-standard", "-z");
  if (!isReleaseWorktreeClean(trackedStatus, untracked)) return null;
  return supplied === undefined || supplied === checkout ? checkout : null;
}

export function releaseMetadata(): Plugin {
  if (process.env.VERCEL_ENV === "preview") {
    throw new Error(
      "Vercel previews require an isolated backend. The configured API rewrite targets production.",
    );
  }
  const revision = buildRevision();
  const deployment = process.env.VERCEL_DEPLOYMENT_ID;
  const values = {
    "jeevika-api-compatibility": apiCompatibility,
    "jeevika-schema-target": clinicalSchemaTarget,
    "jeevika-build-revision": revision,
    "jeevika-deployment-id":
      deployment && /^dpl_[a-zA-Z0-9]{6,100}$/.test(deployment)
        ? deployment
        : null,
  };
  return {
    name: "jeevika-release-metadata",
    transformIndexHtml() {
      return Object.entries(values).flatMap(([name, content]) =>
        content
          ? [
              {
                tag: "meta",
                attrs: { name, content },
                injectTo: "head" as const,
              },
            ]
          : [],
      );
    },
  };
}
