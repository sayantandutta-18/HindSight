import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TS_PACKAGES = [
  "packages/core-ts",
  "packages/harness-ts",
  "packages/cli-ts",
  "packages/model-manager",
  "apps/vscode-extension",
  "apps/desktop",
  "apps/android",
];

const VALID_TIERS = new Set(["local", "mid", "frontier"]);
const FORBIDDEN_EXTENSIONS = [
  ".vsix",
  ".exe",
  ".dmg",
  ".appimage",
  ".deb",
  ".apk",
  ".part",
];
const SECRET_PATTERN =
  /(sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,})/;

function fail(message) {
  console.error(`VERIFY FAILED: ${message}`);
  process.exit(1);
}

function verifyManifests() {
  for (const pkgDir of TS_PACKAGES) {
    const manifestPath = path.join(ROOT, pkgDir, "package.json");
    if (!fs.existsSync(manifestPath)) {
      fail(`Missing package.json in ${pkgDir}`);
    }
    const pkg = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    if (!pkg.name || !pkg.version || !pkg.scripts?.build || !pkg.scripts?.test) {
      fail(`Invalid package.json manifest in ${pkgDir}`);
    }
  }

  const pyprojectPath = path.join(ROOT, "engine-py", "pyproject.toml");
  if (!fs.existsSync(pyprojectPath)) {
    fail("Missing engine-py/pyproject.toml");
  }
  console.log(`1/4 Manifests verified (${TS_PACKAGES.length} TS packages + engine-py).`);
}

function verifyCatalog() {
  const catalogPath = path.join(ROOT, "shared", "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
  if (!Array.isArray(catalog) || catalog.length === 0) {
    fail("shared/catalog.json must be a non-empty array.");
  }

  const seenIds = new Set();
  for (const entry of catalog) {
    if (!entry.id || typeof entry.id !== "string") {
      fail("Catalog entry missing string id.");
    }
    if (seenIds.has(entry.id)) {
      fail(`Duplicate catalog model id: '${entry.id}'`);
    }
    seenIds.add(entry.id);

    if (!VALID_TIERS.has(entry.tier)) {
      fail(`Invalid tier '${entry.tier}' on model '${entry.id}'`);
    }
    if (
      entry.ram_gb !== null &&
      (typeof entry.ram_gb !== "number" || entry.ram_gb <= 0)
    ) {
      fail(`Invalid ram_gb '${entry.ram_gb}' on model '${entry.id}'`);
    }
  }
  console.log(`2/4 Catalog verified (${catalog.length} unique models).`);
}

function verifyGitHygiene() {
  const trackedRaw = execFileSync("git", ["ls-files"], {
    cwd: ROOT,
    encoding: "utf-8",
  });
  const tracked = trackedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const rel of tracked) {
    const lower = rel.toLowerCase();
    if (
      rel === ".env" ||
      rel.startsWith(".env.") ||
      rel === "hintloop.toml" ||
      rel.startsWith(".hintloop/") ||
      rel.startsWith(".venv/") ||
      rel.includes("node_modules/") ||
      rel.includes("/dist/") ||
      rel.startsWith("dist/")
    ) {
      fail(`Forbidden build/secret artifact tracked in Git: ${rel}`);
    }
    if (FORBIDDEN_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      fail(`Forbidden binary/archive artifact tracked in Git: ${rel}`);
    }

    if (rel.includes("/tests/") || rel.startsWith("tests/")) {
      continue;
    }
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      continue;
    }
    const text = fs.readFileSync(full, "utf-8");
    if (SECRET_PATTERN.test(text)) {
      fail(`Potential secret pattern found in tracked file: ${rel}`);
    }
  }
  console.log(`3/4 Git hygiene verified (${tracked.length} tracked files).`);
}

function findPythonExecutable() {
  const winVenv = path.join(ROOT, ".venv", "Scripts", "python.exe");
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(ROOT, ".venv", "bin", "python");
  if (fs.existsSync(nixVenv)) return nixVenv;
  return process.platform === "win32" ? "python" : "python3";
}

async function verifyRoutingParity() {
  const fixturesPath = path.join(ROOT, "shared", "routing_fixtures.json");
  const fixtures = JSON.parse(fs.readFileSync(fixturesPath, "utf-8"));
  const coreDist = path.join(ROOT, "packages", "core-ts", "dist", "index.js");
  if (!fs.existsSync(coreDist)) {
    fail(
      "packages/core-ts/dist/index.js not found. Run 'npm run build --prefix packages/core-ts' first."
    );
  }

  const core = await import(pathToFileURL(coreDist).href);
  const pyExe = findPythonExecutable();
  const pyScript = [
    "import json, sys",
    "from pathlib import Path",
    "from hintloop.router import RoutingInput, classify_task",
    "fixtures = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))",
    "out = []",
    "for fx in fixtures:",
    "    ri = RoutingInput(task=fx['task'], files=fx.get('files', []), attempt=fx.get('attempt', 1), previous_failed=fx.get('previous_failed', False), requires_tools=fx.get('requires_tools', True))",
    "    d = classify_task(ri)",
    "    out.append({'name': fx['name'], 'tier': d.tier, 'score': d.score})",
    "print(json.dumps(out))",
  ].join("\n");

  const pyOut = execFileSync(pyExe, ["-c", pyScript, fixturesPath], {
    cwd: ROOT,
    encoding: "utf-8",
  });
  const pyResults = JSON.parse(pyOut);

  for (let i = 0; i < fixtures.length; i++) {
    const fx = fixtures[i];
    const tsDec = core.classifyTask({
      task: fx.task,
      files: fx.files ?? [],
      attempt: fx.attempt ?? 1,
      previous_failed: fx.previous_failed ?? false,
      requires_tools: fx.requires_tools ?? true,
    });
    const pyDec = pyResults[i];
    if (
      tsDec.tier !== fx.expected_tier ||
      pyDec.tier !== fx.expected_tier ||
      tsDec.tier !== pyDec.tier ||
      tsDec.score !== pyDec.score
    ) {
      fail(
        `Routing parity mismatch on '${fx.name}': expected=${fx.expected_tier}, ts=${tsDec.tier}(${tsDec.score}), py=${pyDec.tier}(${pyDec.score})`
      );
    }
  }
  console.log(
    `4/4 Cross-language routing parity verified (${fixtures.length} fixtures).`
  );
}

async function main() {
  verifyManifests();
  verifyCatalog();
  verifyGitHygiene();
  await verifyRoutingParity();
  console.log("All anti-drift repository checks passed.");
}

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
