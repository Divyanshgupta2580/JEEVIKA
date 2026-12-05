import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha256 = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const history = readJson(new URL("../.github/historical-gitleaks-dispositions.json", import.meta.url));
const knownHistory = new Set(Object.values(history.findings).flat());
const sheetJs = {
  lockfile: "frontend/website/package-lock.json",
  version: "0.20.3",
  url: "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz",
  integrity: "sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==",
  expiresAt: "2027-01-04T00:00:00Z",
  advisories: {
    "GHSA-4r6h-8v6p-xvw6": "09bd5987fa4181c6d83f7d245ba9cbc8d94333e614f100385cf6c43c02f285e7",
    "GHSA-5pgg-2g8v-p4x9": "6ad68828b2fdfe1d0b0314c0b98c81612a0a8f5efd425b5e2f35aca9247eee90",
  },
};

function requireGate(condition, message) {
  if (!condition) throw new Error(message);
}

function requireCurrent(expiresAt, now, label) {
  requireGate(now < Date.parse(expiresAt), `${label} disposition expired`);
}

export function verifyGitleaks(findings, exitCode, now = Date.now()) {
  requireGate(Array.isArray(findings), "Invalid Gitleaks report");
  requireGate(exitCode === (findings.length ? 17 : 0), "Gitleaks scan failed or disagrees with its report");
  if (findings.length) requireCurrent(history.expiresAt, now, "Gitleaks");

  const seen = new Set();
  for (const row of findings) {
    requireGate(row?.Secret === "REDACTED" && row.Match?.includes("REDACTED"), "Gitleaks finding lacks redaction");
    const key = sha256([
      row.Commit, row.File, row.RuleID, row.StartLine, row.EndLine,
      row.StartColumn, row.EndColumn, row.Fingerprint,
    ]);
    requireGate(knownHistory.has(key), `Unreviewed Gitleaks finding ${key}`);
    requireGate(!seen.has(key), `Duplicate Gitleaks finding ${key}`);
    seen.add(key);
  }
  return seen.size;
}

// Advisory JSON can arrive with fields in a different order.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function verifyOsv(report, exitCode, archive, now = Date.now()) {
  requireGate(Array.isArray(report?.results), "Invalid OSV report");
  const seen = new Set();
  for (const { source, packages } of report.results) {
    requireGate(
      source?.type === "lockfile" && typeof source.path === "string" &&
        relative(process.cwd(), source.path) === sheetJs.lockfile &&
        Array.isArray(packages) && packages.length === 1,
      "Unexpected OSV finding source or additional packages",
    );
    const [{ package: pkg, vulnerabilities, groups }] = packages;
    requireGate(
      pkg?.name === "xlsx" && pkg.version === sheetJs.version &&
        pkg.ecosystem === "npm" && pkg.purl === `pkg:npm/xlsx@${sheetJs.version}?source=OTHER` &&
        Array.isArray(vulnerabilities) && vulnerabilities.length > 0 && Array.isArray(groups),
      "Unexpected OSV package or finding data",
    );
    for (const item of vulnerabilities) {
      requireGate(
        Object.hasOwn(sheetJs.advisories, item.id) && sha256(canonical(item)) === sheetJs.advisories[item.id] &&
          !seen.has(item.id),
        "Unreviewed, changed or duplicate OSV advisory",
      );
      seen.add(item.id);
    }
    const grouped = groups.flatMap(({ ids }) => ids);
    requireGate(
      grouped.length === vulnerabilities.length &&
        new Set(grouped).size === grouped.length &&
        vulnerabilities.every(({ id }) => grouped.includes(id)),
      "Unexpected OSV advisory groups",
    );
  }
  requireGate(exitCode === (seen.size ? 1 : 0), "OSV scan failed or disagrees with its report");
  if (!seen.size) return 0;
  requireCurrent(sheetJs.expiresAt, now, "SheetJS");

  const lock = readJson(sheetJs.lockfile);
  const pinned = lock.packages?.["node_modules/xlsx"];
  requireGate(
    lock.packages?.[""]?.dependencies?.xlsx === sheetJs.url &&
      pinned?.version === sheetJs.version && pinned.resolved === sheetJs.url && pinned.integrity === sheetJs.integrity &&
      Object.keys(lock.packages).filter((path) => /(?:^|\/)node_modules\/xlsx$/.test(path)).length === 1,
    "SheetJS lockfile differs from the reviewed artifact",
  );
  const integrity = "sha512-" + createHash("sha512").update(readFileSync(archive)).digest("base64");
  requireGate(integrity === sheetJs.integrity, "SheetJS artifact checksum changed");
  const manifest = JSON.parse(execFileSync("tar", ["-xOf", archive, "package/package.json"], { encoding: "utf8" }));
  requireGate(manifest.name === "xlsx" && manifest.version === sheetJs.version, "SheetJS artifact manifest changed");
  return seen.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , scanner, reportPath, status, archive] = process.argv;
  try {
    requireGate(scanner === "gitleaks" || scanner === "osv", "Unknown scanner");
    const report = readJson(reportPath);
    const count = scanner === "gitleaks"
      ? verifyGitleaks(report, Number(status))
      : verifyOsv(report, Number(status), archive);
    console.log(`${scanner}: ${count} dispositioned findings, zero unreviewed findings`);
  } catch (error) {
    // Decoder and OS errors may include report content. Only print gate diagnostics.
    console.error(error?.constructor === Error && !error.code ? error.message : "Security report or artifact could not be verified");
    process.exitCode = 1;
  }
}
