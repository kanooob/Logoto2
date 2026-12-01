import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const VERSION_TS_PATH = path.join(ROOT_DIR, 'src/shared/version.ts');
const CHANGELOG_PATH = path.join(ROOT_DIR, 'CHANGELOG.md');

const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;

function readPackageJson() {
  return JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
}

function readSharedVersion() {
  const content = fs.readFileSync(VERSION_TS_PATH, 'utf8');
  const match = content.match(/export const BOT_VERSION = '(\d+\.\d+\.\d+)';/);
  return match ? match[1] : null;
}

function writeSharedVersion(nextVersion) {
  const content =
    `export const BOT_VERSION = '${nextVersion}';\n` +
    `export const BOT_VERSION_TAG = \`v\${BOT_VERSION}\`;\n` +
    `export const BOT_FOOTER_TEXT = \`Logoto \${BOT_VERSION_TAG}\`;\n`;
  fs.writeFileSync(VERSION_TS_PATH, content, 'utf8');
}

function bumpVersion(current, kind) {
  const match = current.match(SEMVER_REGEX);
  if (!match) {
    throw new Error(`Invalid current SemVer version: "${current}"`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (SEMVER_REGEX.test(kind)) return kind;

  throw new Error(
    `Invalid bump argument "${kind}". Expected "major", "minor", "patch", or "X.Y.Z".`
  );
}

function prependChangelogEntry(nextVersion, kind, note) {
  if (!note) return;
  const date = new Date().toISOString().slice(0, 10);
  const label =
    kind === 'major'
      ? 'Majeur'
      : kind === 'minor'
        ? 'Mineur'
        : kind === 'patch'
          ? 'Patch'
          : 'Version';

  const entry = `## [${nextVersion}] - ${date} (${label})\n\n- ${note}\n\n`;

  if (!fs.existsSync(CHANGELOG_PATH)) {
    fs.writeFileSync(CHANGELOG_PATH, `# Changelog\n\n${entry}`, 'utf8');
    return;
  }

  const existing = fs.readFileSync(CHANGELOG_PATH, 'utf8');
  const headerMatch = existing.match(/^# Changelog\s*\r?\n+/);
  if (headerMatch) {
    const rest = existing.slice(headerMatch[0].length);
    fs.writeFileSync(CHANGELOG_PATH, `# Changelog\n\n${entry}${rest}`, 'utf8');
  } else {
    fs.writeFileSync(CHANGELOG_PATH, `${entry}${existing}`, 'utf8');
  }
}

const args = process.argv.slice(2);

if (args.includes('--check')) {
  const pkg = readPackageJson();
  const shared = readSharedVersion();
  if (!SEMVER_REGEX.test(pkg.version || '')) {
    console.error(`[version:check] Invalid package.json version: ${pkg.version}`);
    process.exit(1);
  }
  if (pkg.version !== shared) {
    console.error(
      `[version:check] Version mismatch: package.json=${pkg.version} vs src/shared/version.ts=${shared}`
    );
    process.exit(1);
  }
  console.log(`[version:check] OK (v${pkg.version})`);
  process.exit(0);
}

const kind = args[0];
if (!kind) {
  console.error('Usage: node scripts/bump-version.mjs <major|minor|patch|X.Y.Z> [--note "..."]');
  process.exit(1);
}

let note = '';
const noteIdx = args.indexOf('--note');
if (noteIdx !== -1 && args[noteIdx + 1]) {
  note = args.slice(noteIdx + 1).join(' ').trim();
} else if (args[1] && !args[1].startsWith('--')) {
  note = args.slice(1).join(' ').trim();
}

const pkg = readPackageJson();
const prevVersion = pkg.version;
const nextVersion = bumpVersion(prevVersion, kind);

pkg.version = nextVersion;
fs.writeFileSync(PACKAGE_JSON_PATH, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
writeSharedVersion(nextVersion);
prependChangelogEntry(nextVersion, kind, note);

console.log(`[version:bump] ${prevVersion} -> ${nextVersion}`);
