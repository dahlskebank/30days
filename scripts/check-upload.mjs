/*
 * ============================================================
 *  DOES A BROWSER GET THE RIGHT FILES?  —  scripts/check-upload.mjs
 * ============================================================
 *  Fetches the CSS and JS files that the pages name from the live site, the
 *  way a browser asks for them, and compares each one byte for byte with the
 *  file in the build. Anything else with ?v= in its address is checked too.
 *
 *  Run via:  npm run check:upload
 *       or:  node scripts/check-upload.mjs [LOCAL_DIR]     (default _site)
 *
 *  Both deploys run it as their last step. By hand: only while the build
 *  folder still holds what was deployed, and never in the first minutes
 *  after files were uploaded some other way. See "Why" below.
 *
 *  Why it exists: some hosts remember a file's size for a while. A file
 *  that is overwritten is then sent with the new content but the OLD length,
 *  so a script that grew loses its end. The host also keeps the compressed
 *  copy it made, under that address, for as long as the file may be cached
 *  (a year). curl sees nothing wrong: it doesn't ask for compression, and
 *  the uncompressed copy is another one. Asking too early makes the bad copy,
 *  which is why the deploy waits first. Full story: docs/deploy.md.
 *
 *  Exit code:  0  every file is right
 *              1  a browser gets a wrong file
 *              2  not checked: the site can't be reached or asks for a login, or
 *                 there is nothing to check
 * ============================================================
 */

import dns from "node:dns";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { loadSiteData } from "./site-data.js";

// What Chrome asks for, what older programs ask for, and what curl gets. The
// host may keep one copy of each, and only one of them may be wrong.
export const ACCEPT_ENCODINGS = ["gzip, deflate, br, zstd", "gzip", "identity"];

/* --- What to check ------------------------------------------- */

// The address of a stylesheet or script, in quotes or right after a "=".
const CSS_JS = /(?<=["'`=])[^"'`=\s<>]+\.(?:css|m?js)(?:\?[^"'`\s<>]*)?(?=["'`\s>])/g;

// Any address with ?v= in it. A srcset has several, with commas between them.
// Found from the middle: read backwards from "?v=" to where the address starts.
// One pattern for the whole address would be slow on a font or a picture that is
// written into the page as text, which is one word of a hundred thousand letters.
function stamped(text) {
	const found = [];
	for (const { index, 0: end } of text.matchAll(/\?v=[^"'`\s,()<>]+/g)) {
		let start = index;
		while (start > 0 && !/["'`\s,()<>=]/.test(text[start - 1])) start--;
		found.push(text.slice(start, index) + end);
	}
	return found;
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

// pageAssets("_site", "mysite.no") → [{ url: "/assets/js/a.js?v=1", file: "…/_site/assets/js/a.js" }]
// Stylesheets and scripts are read as well as pages: they load other files.
export function pageAssets(localDir, siteHost) {
	const found = new Map();
	for (const name of fs.readdirSync(localDir, { recursive: true })) {
		if (!/\.(html|css|m?js)$/.test(name) || !isFile(path.join(localDir, name))) continue;
		const text = fs.readFileSync(path.join(localDir, name), "utf8");
		const standsOn = `https://${siteHost}/${encodeURI(name.replaceAll("\\", "/"))}`;
		for (const address of [...(text.match(CSS_JS) || []), ...stamped(text)]) {
			const url = URL.parse(address.replaceAll("&amp;", "&"), standsOn);
			// PHP is left out: the server answers with what it does, not with the file.
			if (url?.host !== siteHost || url.pathname.endsWith(".php")) continue;
			let file;
			try {
				file = path.join(localDir, decodeURIComponent(url.pathname));
			} catch {
				continue; // "50%.js" in some script's text: not an address
			}
			if (isFile(file)) found.set(url.pathname + url.search, file);
		}
	}
	return [...found].map(([url, file]) => ({ url, file })).sort((a, b) => (a.url < b.url ? -1 : 1));
}

/* --- One answer ---------------------------------------------- */

const DECODERS = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync };

export function decode(body, encoding = "identity") {
	if (encoding === "identity") return body;
	if (!DECODERS[encoding]) throw new Error(`unknown compression "${encoding}"`);
	return DECODERS[encoding](body);
}

export function compare(local, served) {
	if (served.length !== local.length) return "size";
	return served.equals(local) ? "ok" : "content";
}

/* --- The check ----------------------------------------------- */

// get(url, acceptEncoding) → { status, encoding, body }, or it throws.
// One request at a time: many at once make a shared host answer "busy".
export async function checkUpload({ assets, get, pause = 2000 }) {
	// A busy host or a dropped connection says nothing about the file, so ask
	// again, twice at most.
	const ask = async (url, encoding) => {
		for (let attempt = 1; ; attempt++) {
			try {
				const answer = await get(url, encoding);
				if (attempt === 3 || (answer.status !== 429 && answer.status < 500)) return answer;
			} catch (error) {
				if (attempt === 3) return { error: error.message };
			}
			await new Promise((resolve) => setTimeout(resolve, pause));
		}
	};

	if (!assets.length) return { checked: 0, failures: [], unchecked: "the pages name no CSS or JS files on this site" };
	const home = await ask("/", "identity");
	if (home.error) return { checked: 0, failures: [], unchecked: `the site can't be reached (${home.error})` };
	if (home.status === 401) return { checked: 0, failures: [], unchecked: "the site asks for a login" };

	const failures = [];
	let checked = 0;
	for (const { url, file } of assets) {
		const local = fs.readFileSync(file);
		for (const encoding of ACCEPT_ENCODINGS) {
			checked++;
			const answer = await ask(url, encoding);
			let problem = answer.error || (answer.status !== 200 && `status ${answer.status}`);
			if (!problem) {
				try {
					const served = decode(answer.body, answer.encoding);
					const result = compare(local, served);
					if (result === "size") problem = `${served.length} bytes, but the file has ${local.length}`;
					if (result === "content") problem = "another content than the file in the build";
				} catch (error) {
					problem = `can't be unpacked (${error.message})`;
				}
			}
			if (problem) failures.push(`${url}  [${encoding}]  ${problem}`);
		}
	}
	return { checked, failures };
}

/* --- The live server ----------------------------------------- */

// The server's address comes from a DNS question. The usual way (dns.lookup,
// and every browser) reads the hosts file first, and there the domain may point
// at this PC: the build would be compared with itself, and always pass.
// The DNS servers are named because Node can't always find the ones Windows uses.
export async function resolveIp(host, resolver) {
	if (!resolver) {
		resolver = new dns.promises.Resolver({ timeout: 3000, tries: 2 });
		resolver.setServers(["1.1.1.1", "8.8.8.8"]);
	}
	return (await resolver.resolve4(host))[0];
}

// Redirects aren't followed: a page that asks for a file should get the file.
const liveGet = (ip, host) => (url, acceptEncoding) =>
	new Promise((resolve, reject) => {
		const request = https.get(
			{ host: ip, servername: host, path: url, headers: { host, "accept-encoding": acceptEncoding }, timeout: 20000 },
			(answer) => {
				const parts = [];
				answer
					.on("data", (part) => parts.push(part))
					.on("error", reject)
					.on("end", () => resolve({ status: answer.statusCode, encoding: answer.headers["content-encoding"], body: Buffer.concat(parts) }));
			},
		);
		request.on("timeout", () => request.destroy(new Error("no answer within 20 seconds"))).on("error", reject);
	});

/* --- The command ---------------------------------------------
 *  Only when this file is run, not when a test imports it. realpath, because
 *  the project may have been opened through a linked folder. */
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
	const localDir = path.resolve(root, process.argv[2] || "_site");
	const { protocol, host } = new URL(loadSiteData().url);

	let result;
	if (protocol !== "https:" || /(^|\.)example\.(com|org|net)$/.test(host)) {
		result = { failures: [], unchecked: `the url in site.json is ${protocol}//${host}` };
	} else if (!isFile(path.join(localDir, "index.html"))) {
		result = { failures: [`there is no index.html in ${localDir}. Is it the right folder?`] };
	} else {
		const assets = pageAssets(localDir, host);
		const files = `${assets.length} file${assets.length === 1 ? "" : "s"}`;
		console.log(`check-upload: ${files} on https://${host}, the way a browser asks for them …`);
		try {
			result = await checkUpload({ assets, get: liveGet(await resolveIp(host), host) });
		} catch (error) {
			result = { failures: [], unchecked: error.message };
		}
		if (!result.failures.length && !result.unchecked) console.log(`check-upload: all right, ${files} in ${result.checked} requests`);
	}

	if (result.unchecked) {
		console.error(`check-upload: NOT CHECKED: ${result.unchecked}.`);
		process.exitCode = 2;
	} else if (result.failures.length) {
		for (const failure of result.failures) console.error(`  WRONG  ${failure}`);
		console.error("check-upload: browsers get wrong files. What to do: docs/deploy.md → \"When the check finds a wrong file\".");
		process.exitCode = 1;
	}
}
