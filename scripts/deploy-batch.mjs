/*
 * ============================================================
 *  ADDITIVE DEPLOY BATCH  —  scripts/deploy-batch.mjs
 * ============================================================
 *
 *  Writes three files in _temp/deploy/ that upload the built site
 *  WITHOUT deleting anything on the server:
 *
 *    1-files.batch   for sftp: one `-mkdir` per folder and one `put` per
 *                    file, for everything except the pages
 *    2-pages.batch   the pages, and what has to go up together with them
 *    upload.sh       runs it all: the files, a wait, the pages, and then
 *                    scripts/check-upload.mjs
 *
 *  Run via:  npm run deploy:batch
 *       or:  node scripts/deploy-batch.mjs [LOCAL_DIR]   (default _site)
 *  This only writes the files. Then upload:  bash _temp/deploy/upload.sh
 *
 *  Why the pages wait: some hosts remember a file's old size for a while
 *  and send a new script cut off. See "The pages go last" in docs/deploy.md.
 *
 *  Why it exists: deploy.sh (lftp mirror --delete) is the real, full
 *  deploy, run from an interactive Git Bash. lftp hangs in a shell
 *  without a terminal (Claude's, for one), so those use this ADDITIVE
 *  path instead: it overwrites and adds, never deletes. A file removed
 *  from the build stays on the server until the next `npm run deploy`.
 *
 *  SINGLE SOURCE OF TRUTH: the active `EXCLUDES+=" --exclude-glob '…'"`
 *  and `UPLOAD_LAST+=…` lines in deploy.sh, and its two waits.
 *  This file keeps NO list of its own. It parses
 *  deploy.sh and applies lftp's own matching rules, so both deploy
 *  paths skip exactly the same remote-only files. (Lesson from a
 *  derived project: one exclude list had been copied into four
 *  places and only two got updated, so a deploy overwrote a file
 *  the server owned.)
 *
 *  It also refuses the same targets deploy.sh refuses (placeholder
 *  site.json url, a DEPLOY_REMOTE that isn't this site's folder):
 *  an additive upload can't delete, but it can still overwrite
 *  ANOTHER site's index.html. And the same leftovers (example.com /
 *  yoursite.com in the built robots.txt or security.txt, a
 *  security.txt about to expire, the footer copyright still the
 *  template value in site.json, a legal page still marked
 *  legalPlaceholder).
 *
 *  Order of operations: checks → walk → build lines → LEAK CHECK →
 *  only then write. Any failure exits 1 without writing anything, and
 *  the files from an earlier run are removed first, so a failed run
 *  never leaves something behind that could still be uploaded.
 *  They are build artefacts (in the gitignored _temp/): make them
 *  again, never edit or commit them.
 *
 * ============================================================
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// scripts/site-data.js is CommonJS (module.exports); an ES module loads it
// through createRequire. It reads site.json — or site.js, if a project has
// converted to that — the same way eleventy.config.js and deploy.sh do.
const { loadSiteData } = createRequire(import.meta.url)("./site-data.js");

// Project root = the folder above scripts/, wherever this is run from.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL_DIR = path.resolve(ROOT, process.argv[2] || "_site");
const OUT_DIR = path.join(ROOT, "_temp", "deploy");
const FILES_BATCH = path.join(OUT_DIR, "1-files.batch");
const PAGES_BATCH = path.join(OUT_DIR, "2-pages.batch");
const UPLOAD_SH = path.join(OUT_DIR, "upload.sh");

// Forward-slash path relative to the project root, for log lines and the batch.
const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");

const die = (msg) => {
	console.error("deploy-batch: " + msg);
	console.error("deploy-batch: nothing written. Do not deploy.");
	process.exit(1);
};

// What an earlier run wrote must not survive a failed one. deploy.batch is from
// before the pages went last: everything in one go.
for (const file of [FILES_BATCH, PAGES_BATCH, UPLOAD_SH, path.join(OUT_DIR, "deploy.batch")]) rmSync(file, { force: true });

// --- .env: the same file deploy.sh reads --------------------------------------
// Only DEPLOY_* keys, parsed as plain KEY=value text (never executed), CRLF-safe.
// The environment is a fallback, so the script can be tried without a .env.
const fileEnv = {};
const envPath = path.join(ROOT, ".env");
if (existsSync(envPath)) {
	for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
		if (/^\s*#/.test(line)) continue;
		const m = line.match(/^(DEPLOY_[A-Z_]+)=(.*)$/);
		if (m) fileEnv[m[1]] = m[2].trim();
	}
}
const env = (key) => fileEnv[key] || process.env[key] || "";

const remote = env("DEPLOY_REMOTE");
const host = env("DEPLOY_HOST");
const user = env("DEPLOY_USER");
const key = env("DEPLOY_KEY");

// Same allowlists as deploy.sh. They also keep every value safe inside the
// double-quoted batch lines and upload.sh.
if (!host || !user) die("DEPLOY_HOST or DEPLOY_USER not set in .env or the environment.");
if (!remote) die("DEPLOY_REMOTE not set in .env or the environment.");
if (!/^[A-Za-z0-9._/~-]+$/.test(remote)) die("DEPLOY_REMOTE contains invalid characters.");
if (!/^[A-Za-z0-9.-]+$/.test(host)) die("DEPLOY_HOST contains invalid characters.");
if (!/^[A-Za-z0-9._-]+$/.test(user)) die("DEPLOY_USER contains invalid characters.");
// DEPLOY_KEY ends up inside the `sftp -i "…"` command in upload.sh (and, in
// deploy.sh, inside the ssh command lftp hands to a shell), so it gets an
// allowlist like the others. Spaces are allowed: the default key lives under
// /c/Users/<name>/.ssh/, and the path is quoted wherever it is used.
if (key && !/^[A-Za-z0-9 ._/~:-]+$/.test(key)) die("DEPLOY_KEY contains invalid characters (allowed: letters, digits, space . _ / ~ : -).");

// --- deploy.sh: read it once, minus its comments --------------------------------
const deployShPath = path.join(ROOT, "deploy.sh");
if (!existsSync(deployShPath)) die("deploy.sh not found. It carries the exclude list this script depends on.");

// Bash treats an unquoted '#' at the start of a word as the start of a comment.
// Strip those, so a commented-out `# EXCLUDES+=…` line counts for nothing,
// exactly as it does when bash runs deploy.sh.
function stripComment(line) {
	let quote = null;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			if (c === quote) quote = null;
			else if (c === "\\" && quote === '"') i++;
			continue;
		}
		if (c === "'" || c === '"') quote = c;
		else if (c === "\\") i++;
		else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
	}
	return line;
}
const code = readFileSync(deployShPath, "utf8").split(/\r?\n/).map(stripComment);
const codeText = code.join("\n");

// --- Target checks (the same rules as deploy.sh's "Target sanity checks") -----
const minMatch = codeText.match(/^MIN_REMOTE_SEGMENTS=(\d+)\s*$/m);
const MIN_REMOTE_SEGMENTS = minMatch ? Number(minMatch[1]) : 3;
if (!minMatch) console.log("deploy-batch: MIN_REMOTE_SEGMENTS not found in deploy.sh, using 3.");

if (remote.endsWith("/")) die(`DEPLOY_REMOTE must not end in '/' (got '${remote}').`);
const segs = remote.replace(/^\//, "").split("/");
if (segs.some((s) => s === "" || s === "." || s === ".." || s.startsWith("~"))) {
	die(`DEPLOY_REMOTE '${remote}' contains an empty, '.', '..' or '~' folder. Write the plain full path.`);
}
if (remote.startsWith("/") && segs.length < MIN_REMOTE_SEGMENTS) {
	die(`DEPLOY_REMOTE '${remote}' is only ${segs.length} folder(s) deep. That looks like an account root, not a site folder.`);
}

let site = {};
let siteHost = "";
try {
	site = loadSiteData();
	siteHost = new URL(site.url).hostname;
} catch {
	die('could not read a valid "url" from src/_data/site.json (or site.js).');
}
if (/(^|\.)example\.(com|org|net)$/.test(siteHost)) {
	die(`src/_data/site.json "url" is still the placeholder (${siteHost}). Set the real domain first.`);
}
const bareHost = siteHost.replace(/^www\./, "");
const remoteLast = segs[segs.length - 1].toLowerCase();
if (![bareHost, siteHost, bareHost.split(".")[0]].includes(remoteLast)) {
	if (env("DEPLOY_ALLOW_PATH_MISMATCH") === "1") {
		console.log(`deploy-batch: note: DEPLOY_REMOTE ends in '/${remoteLast}', not '/${bareHost}' (allowed by DEPLOY_ALLOW_PATH_MISMATCH=1).`);
	} else {
		die(
			`DEPLOY_REMOTE ends in '/${remoteLast}', but site.json says this site is ${siteHost}. ` +
				`Expected '${bareHost}' (or '${bareHost.split(".")[0]}'). If '${remoteLast}' really is this ` +
				"site's docroot, set DEPLOY_ALLOW_PATH_MISMATCH=1 in .env.",
		);
	}
}

// --- Sentinel, mirroring deploy.sh's own ---------------------------------------
// An additive batch can't delete anything, but a batch built from an empty or
// half-built folder "succeeds" while uploading nothing useful.
if (!existsSync(path.join(LOCAL_DIR, "index.html"))) {
	die(`${rel(LOCAL_DIR)}/index.html missing. Run \`npm run build\` first.`);
}

// --- Placeholders in the BUILT files (same checks as deploy.sh) ----------------
// The build only warns about site.json template values; this stops them going live.
const builtText = (f) => {
	const p = path.join(LOCAL_DIR, f);
	return existsSync(p) ? readFileSync(p, "utf8") : "";
};
for (const f of ["robots.txt", ".well-known/security.txt"]) {
	if (/example\.(com|org|net)|yoursite\.com/i.test(builtText(f))) {
		die(`${rel(LOCAL_DIR)}/${f} still contains example.com / yoursite.com. Fix src/_data/site.json (url, security.contact) and rebuild.`);
	}
}
const expiresMatch = builtText(".well-known/security.txt").match(/^Expires:\s*(\S+)/im);
if (expiresMatch) {
	const daysLeft = Math.floor((new Date(expiresMatch[1]) - Date.now()) / 864e5);
	if (daysLeft < 30) {
		die(
			`security.txt Expires is ${daysLeft} day(s) away (under 30, or already passed). Set site.json ` +
				'security.expires to "" (build date + 1 year) or a date ~12 months ahead, and rebuild.',
		);
	}
}
// Footer placeholders are read from site.json itself, not grepped out of the
// built home page: a contact form whose label says "Your Name" is page copy,
// not a misconfiguration, and used to block every deploy.
const footer = site.footer || {};
const footerPlaceholders = [
	footer.copyrightName === "Your Name" && "footer.copyrightName",
	/yoursite\.com/i.test(footer.copyrightUrl || "") && "footer.copyrightUrl",
].filter(Boolean);
if (footerPlaceholders.length) {
	die(`src/_data/site.json still has the template value in ${footerPlaceholders.join(" and ")}. Fix and rebuild.`);
}
// A legal page (if the site has one) carries this HTML comment while
// src/legal.njk still has legalPlaceholder: true — which also keeps it noindex. A finished site that
// forgot the switch would launch with its privacy page deindexed.
if (/<!-- legalPlaceholder: true/.test(builtText("legal/index.html"))) {
	die(`${rel(LOCAL_DIR)}/legal/index.html is still the placeholder legal text: set legalPlaceholder: false in src/legal.njk (after replacing the text) and rebuild.`);
}

// --- The two lists, read straight out of deploy.sh --------------------------------
// EXCLUDES = the active EXCLUDES= / EXCLUDES+= lines, plus any --exclude-glob
// written straight onto the mirror line (some derived projects' deploy.sh do that).
// UPLOAD_LAST = its lines, written the same way.
const mirrorLines = code.filter((l) => /\bmirror\b.*--reverse/.test(l));
if (!mirrorLines.length) die("no `mirror --reverse` line found in deploy.sh. Its shape changed; refusing to guess.");
const isExcludesLine = (l) => /^\s*EXCLUDES\+?=/.test(l);
const isLastLine = (l) => /^\s*UPLOAD_LAST\+?=/.test(l);
function globs(lines) {
	const text = lines.join("\n");
	const found = [...text.matchAll(/--exclude-glob\s+'([^']+)'/g)].map((m) => m[1]);
	if (found.length !== (text.match(/--exclude-glob\b/g) || []).length) {
		die("deploy.sh has an --exclude-glob that isn't followed by a 'single-quoted' pattern. Quote it the same way as the others.");
	}
	return found;
}
const patterns = globs([...code.filter(isExcludesLine), ...mirrorLines]);
const usesVariable = code.some(isExcludesLine);
if (usesVariable && !mirrorLines.every((l) => /\$\{?EXCLUDES\}?/.test(l))) {
	die("deploy.sh defines EXCLUDES but a mirror line doesn't pass $EXCLUDES to lftp. The two deploy paths would disagree.");
}
const lastPatterns = globs(code.filter(isLastLine));
if (!lastPatterns.length) {
	die("deploy.sh has no UPLOAD_LAST list, so the pages can't go last. Copy that block from the deploy.sh of the boilerplate this site was made from.");
}
// The full mirror, the one that deletes, comes last. One without --delete runs
// before it and must leave the pages alone.
if (!mirrorLines.every((l) => /--delete\b/.test(l) || /\$\{?UPLOAD_LAST\}?/.test(l))) {
	die("a mirror line in deploy.sh has neither --delete nor $UPLOAD_LAST. It would send the pages too early.");
}
function seconds(name, otherwise) {
	const found = codeText.match(new RegExp(`^${name}=(\\d+)\\s*$`, "m"));
	if (!found) console.log(`deploy-batch: ${name} not found in deploy.sh, using ${otherwise}.`);
	return found ? Number(found[1]) : otherwise;
}
const WAIT = seconds("ASSET_WAIT_SECONDS", 120);
const CHECK_WAIT = seconds("CHECK_WAIT_SECONDS", 10);
if (!patterns.length) {
	if (!usesVariable) die("no EXCLUDES list or --exclude-glob flags found in deploy.sh. Its shape changed; refusing to guess.");
	console.log("deploy-batch: deploy.sh has no active excludes; every file in the build will be uploaded.");
}

// lftp's matching rules (its PatternSet::Glob, checked against lftp 4.9.2):
//   - the pattern is compared with as many trailing parts of the path as it has
//     '/' characters: no '/' = the name alone, in any folder; 'a/b' = the last
//     two parts; and so on.
//   - '*' matches any run of characters except '/'. A leading dot is NOT
//     special, so '*' also matches '.htaccess'.
//   - a folder is compared with a '/' on the end ("assets/"), so 'dir/*'
//     matches the folder itself as well as everything in it.
// Only '*' and literal characters are supported here. Anything fancier aborts,
// rather than letting an excluded file slip into the batch unnoticed.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const toRule = (p) => {
	if (p.startsWith("/")) {
		die(`exclude '${p}' starts with '/'. lftp then matches nothing at all; drop the leading slash in deploy.sh.`);
	}
	if (/[?[\]\\]/.test(p)) {
		die(`exclude '${p}' uses ?, [ ] or \\. Teach scripts/deploy-batch.mjs that shape before relying on it.`);
	}
	return {
		pattern: p,
		slashes: (p.match(/\//g) || []).length,
		re: new RegExp("^" + p.split("*").map(escapeRe).join("[^/]*") + "$"),
	};
};
const rules = patterns.map(toRule);
const lastRules = lastPatterns.map(toRule);

function matches(rule, relPath) {
	// Walk back from the end of the path, past as many '/' as the pattern has.
	let start = 0;
	let countdown = rule.slashes;
	for (let i = relPath.length - 1; i >= 0; i--) {
		if (relPath[i] !== "/") continue;
		if (countdown === 0) {
			start = i + 1;
			break;
		}
		countdown--;
	}
	return rule.re.test(relPath.slice(start));
}
// relPath: "about/index.html" for a file, "about/" (trailing slash) for a folder.
const excluded = (relPath) => rules.some((rule) => matches(rule, relPath));

// --- Walk the build output --------------------------------------------------------
const dirs = [];
const files = [];
const skipped = [];
(function walk(absDir, relDir) {
	const names = readdirSync(absDir).sort();
	for (const name of names) {
		const r = relDir ? relDir + "/" + name : name;
		const abs = path.join(absDir, name);
		const st = statSync(abs);
		if (st.isDirectory()) {
			if (excluded(r + "/")) {
				skipped.push(r + "/");
				continue;
			}
			dirs.push(r);
			walk(abs, r);
		} else if (st.isFile()) {
			if (excluded(r)) {
				skipped.push(r);
				continue;
			}
			// upload.sh stops when a file is newer than the batches, and this one always would be.
			if (st.mtimeMs > Date.now() + 1000) die(`${rel(abs)} is dated in the future. Save it again (or: touch "${rel(abs)}"), and rebuild.`);
			files.push(r);
		}
	}
})(LOCAL_DIR, "");

// sftp expands * ? [ in a put's LOCAL path as a wildcard, and a quote or
// backslash would break the quoting. Eleventy never writes such names, so
// one showing up means something odd: stop rather than upload the wrong file.
const odd = [...dirs, ...files].filter((r) => /["\\*?[\]\r\n]/.test(r));
if (odd.length) die("file names sftp can't take literally: " + odd.slice(0, 5).join(", "));

const localPrefix = rel(LOCAL_DIR);
const put = (f) => `put "${localPrefix}/${f}" "${remote}/${f}"`;

// --- Leak check, BEFORE the write -------------------------------------------------
// A second, independent pass: every uploaded path AND every folder above it is
// re-tested against every rule. The walk above should already have skipped
// them, so any hit here means a bug, and the batch is not written.
const ancestorsAndSelf = (r, isDir) => {
	const parts = r.split("/");
	const out = [];
	for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/") + "/");
	out.push(isDir ? r + "/" : r);
	return out;
};
const leaks = [
	...dirs.filter((d) => ancestorsAndSelf(d, true).some(excluded)),
	...files.filter((f) => ancestorsAndSelf(f, false).some(excluded)),
];
// A page, or anything in a folder that waits as a whole.
const goesLast = (f) => ancestorsAndSelf(f, false).some((part) => lastRules.some((rule) => matches(rule, part)));
const pages = files.filter(goesLast);
// .htaccess first: it may be what keeps strangers out of the folder it lies in.
const isRules = (f) => path.posix.basename(f) === ".htaccess";
const others = files.filter((f) => !goesLast(f)).sort((a, b) => isRules(b) - isRules(a));

console.log("deploy-batch: excludes (from deploy.sh): " + (patterns.length ? patterns.join(", ") : "none"));
if (skipped.length) {
	console.log(`deploy-batch: present in ${localPrefix}/ but excluded, so NOT uploaded: ` + skipped.join(", "));
}
if (leaks.length) {
	console.error(`deploy-batch: ABORT. ${leaks.length} batch path(s) match an exclude:`);
	for (const l of leaks.slice(0, 20)) console.error("  " + l);
	die("leak check failed.");
}

// --- upload.sh: the order, the wait and the check -----------------------------------
// Same ssh options as deploy.sh, so it fails at once instead of waiting at a prompt.
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const keyArg = key ? `"${key}"` : "~/.ssh/id_ed25519";
const hostKey = env("DEPLOY_STRICT_HOSTKEY") === "1" ? "yes" : "accept-new";
const sftp = `sftp -i ${keyArg} -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=${hostKey}`;
const uploadSh = `#!/usr/bin/env bash
# Written by scripts/deploy-batch.mjs, together with the two batches beside it.
# Uploads the site: adds and overwrites, never deletes. Don't edit this file.
set -euo pipefail

# Everything is in a function, so bash has read the whole file before it starts.
# This file may be written again while it waits.
main() {
  cd "$(dirname "$0")/../.."
  BUILD=${quote(localPrefix)}

  if [ $# -gt 0 ] || { [ -n "\${DRY_RUN:-}" ] && [ "\${DRY_RUN:-}" != 0 ]; } || [ "\${npm_config_dry_run:-}" = true ]; then
    echo "upload.sh: there is no preview here, and no options. Nothing was uploaded." >&2
    echo "  What it would upload is listed in ${rel(FILES_BATCH)} and ${rel(PAGES_BATCH)}." >&2
    exit 1
  fi

  # Copies of the batches, for this run only: if someone makes new ones during the
  # wait, they belong to another build. -p keeps their time.
  RUN=$(mktemp -d ${rel(OUT_DIR)}/run.XXXXXX)
  trap 'rm -rf "$RUN"' EXIT
  cp -p ${rel(FILES_BATCH)} ${rel(PAGES_BATCH)} "$RUN/"

  stop_if_changed "Nothing was uploaded."
  echo "1 of 2: everything except the pages (${others.length} files). \"Failure\" lines about folders that exist are harmless."
  ${sftp} -b "$RUN/${path.basename(FILES_BATCH)}" ${user}@${host}

  echo
  echo "Waiting ${WAIT} seconds, until the server has forgotten the old file sizes ..."
  sleep ${WAIT}

  stop_if_changed "The pages were NOT uploaded: the old pages are live, but with the new CSS and JS. Finish this soon."
  echo "2 of 2: the pages (${pages.length} files)."
  ${sftp} -b "$RUN/${path.basename(PAGES_BATCH)}" ${user}@${host}

  echo
  sleep ${CHECK_WAIT}
  CHECK=0
  node scripts/check-upload.mjs "$BUILD" || CHECK=$?
  case "$CHECK" in
    0) echo "Upload complete." ;;
    2) echo "Upload complete, but not checked: see the reason above." ;;
    *) echo "upload.sh: uploaded, but the check failed: see above." >&2; exit 1 ;;
  esac
}

# The batches belong to the build they were made from. If something in it is
# newer than they are (a new build, or \`npm run watch\` after a save), then new
# pages would go up with old files.
stop_if_changed() {
  local changed
  changed=$(find "$BUILD" -newer "$RUN/${path.basename(PAGES_BATCH)}" -print -quit)
  if [ -n "$changed" ]; then
    echo "upload.sh: $changed changed after the batches were made. $1" >&2
    echo "  Stop npm run watch, then: npm run build && npm run deploy:batch, and run this again." >&2
    exit 1
  fi
}

main "$@"
exit
`;

mkdirSync(OUT_DIR, { recursive: true });
// '-' before mkdir: a folder that exists makes it fail, and '-' tells sftp to carry on.
writeFileSync(FILES_BATCH, [...dirs.map((d) => `-mkdir "${remote}/${d}"`), ...others.map(put)].join("\n") + "\n");
writeFileSync(UPLOAD_SH, uploadSh);
// Last, because its time is what "changed after the batches were made" means.
writeFileSync(PAGES_BATCH, pages.map(put).join("\n") + "\n");
console.log(`deploy-batch: ${dirs.length} folders, ${others.length} files, and ${pages.length} pages last → ${rel(OUT_DIR)}/ (leak check: clean)`);
console.log("");
console.log("Upload it (additive: overwrites + adds, never deletes), from the project root:");
console.log(`  bash ${rel(UPLOAD_SH)}`);
console.log(`It takes at least ${WAIT} seconds: the pages wait until the server has forgotten the old file sizes.`);
