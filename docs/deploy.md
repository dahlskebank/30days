# Deploy

Syncs `_site/` to the webhotel over SFTP, with SSH key login. There is no build here:
`_site/` is the hand-written app, so what is in it is what goes up. Since v1.2.9 the
deploy uploads in two steps, with a wait between them and a check of what browsers
get at the end (see "The pages go last").

The deploy tools are copies from
[dfault-boilerplate](https://github.com/dahlskebank/dfault-boilerplate) v1.7.0. Two
things differ from the boilerplate's versions, and both must survive an update (see
"Updating from the boilerplate"):

- `deploy.sh` has one extra line: `sw.js` goes up last.
- `scripts/site-data.js` is this project's own file. It says what the site's address is,
  because there is no Eleventy `site.json` here. Where a message from the tools says
  "site.json", it means this file.

The boilerplate's own `docs/deploy.md` is the full reference: SSH keys, host keys,
target checks, `EXCLUDES` and the complete troubleshooting table. This file covers
how this project deploys.

## Before a deploy: bump the version

Phones only pick up a new version when `sw.js` changes. So for every deploy, raise the
version in all three places:

- `CACHE` in `_site/sw.js`
- `APP_VERSION` in `_site/app.js`
- `footVersion` in `_site/index.html`

## Run a deploy (Daniel, in Git Bash)

```bash
DRY_RUN=1 ./deploy.sh _site      # preview: changes nothing
./deploy.sh _site                # the real deploy, about 2½ minutes
```

**The preview first.** Read its output: only an `rm` line is a real deletion. A
`Removing old file` followed by `Transferring` is a file being replaced. lftp always
prints one `mkdir -p sftp://…` line for the site's folder, even when it exists; if
that is the only line, there is nothing to upload or delete. A failed login still says
complete, but lists *every* file as `Transferring`. The exit code proves nothing either
way: read the lines.

**The real deploy** goes like this:

1. everything except the pages and `sw.js` (nothing is deleted yet);
2. a wait of 120 seconds;
3. the pages and `sw.js`, and what is no longer in `_site/` is removed from the server;
4. 10 seconds later, a check of what browsers get. The last line says `Deploy complete.`

Don't save files in `_site/` while it runs. A file that changes during the wait stops
the deploy before the pages, so the live site keeps the old pages (with the new files
from step 1). Then deploy again soon.

**Not proven yet:** the two-step `deploy.sh` has only run against a pretend lftp
(2026-12-27, also in the boilerplate). Watch the first real run.

## Additive upload without lftp (how Claude deploys)

lftp can hang in Claude's shell, so Claude uploads with plain `sftp` instead. This also
works from any terminal, and needs no lftp:

```bash
node scripts/deploy-batch.mjs _site   # writes the batches, uploads nothing
bash _temp/deploy/upload.sh           # uploads: files, wait, pages + sw.js, check
```

`deploy-batch.mjs` must end with `leak check: clean`, or nothing may be uploaded. It
reads `EXCLUDES` and `UPLOAD_LAST` from `deploy.sh`, so there is one list for both
ways. `upload.sh` adds and overwrites, but **never deletes**: a file removed from
`_site/` stays on the server until the next `./deploy.sh`. The batches and `upload.sh`
land in `_temp/deploy/` (gitignored), and are written again for every upload.

## The pages go last

On 2026-12-27 another site broke right after a correct upload: browsers got changed
scripts at the length of the **old** files, so a script that had grown lost its end.
The host had remembered the old sizes, and only when a file was asked for in the first
seconds after it was overwritten. Two minutes later every file came out whole. So the
deploy first sends the files, waits, and then sends what makes browsers ask for them.

What waits here (`UPLOAD_LAST` in `deploy.sh`):

- `*.html`: the pages (`*.php` is on the list too, from the boilerplate; this site has
  none).
- `sw.js`: the line this project adds. The app's files have no `?v=` in their names,
  so a new page asks for the same addresses as the old one. What makes a phone fetch the
  new files is the service worker. Every time the app opens, the phone looks for a new
  `sw.js`, and a new worker installs by fetching `app.js`, `styles.css` and the rest.
  If `sw.js` went up together with them, a phone could fetch a cut `app.js` in those
  first seconds and keep it in its own cache until the next deploy. Last, after the
  wait, the worker only fetches files that have been whole for two minutes.

The check asks for `sw.js` too, so both ways wait `CHECK_WAIT_SECONDS` (10) before it.

**While HTTP caching is off** (the `no-cache` block in `.htaccess`, for the test phase),
the host shouldn't keep a wrong copy: every request asks again. The day the long
caching in `.htaccess` is switched on, the app's files need a `?v=` in their names (or
new names), because the wait only protects addresses that change.

### When the check finds a wrong file

`check-upload: … WRONG /app.js …` means a browser gets something other than the
file in `_site/`. The file on the server is most likely right. It's the copy the host
hands out for that address that is wrong.

- With caching off, run the check again a minute later: `node scripts/check-upload.mjs _site`.
  Don't run it in the first two minutes after files went up some other way: asking too
  early is what makes the bad copy.
- Still wrong? Then the host kept it after all, and the file needs a new address (a
  `?v=` or a new name). That is a code change in `app.js`, `index.html` and `sw.js`.

`check-upload: NOT CHECKED` is no error in the upload: the site couldn't be reached, or
asked for a login.

## Files involved

| File | Purpose |
|------|---------|
| `deploy.sh` | The deploy (lftp): target checks, the two steps, the wait, the check. Holds `EXCLUDES`, `UPLOAD_LAST`, `ASSET_WAIT_SECONDS` and `CHECK_WAIT_SECONDS`. |
| `scripts/deploy-batch.mjs` | Writes the two sftp batches and `upload.sh` (the additive upload). |
| `scripts/check-upload.mjs` | The last step of both: fetches every CSS and JS file the pages and scripts name, the way Chrome asks, and compares it byte for byte with `_site/`. |
| `scripts/site-data.js` | This project's own: the site's address, for the target checks and the check. |
| `.env` | `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_REMOTE`, optional `DEPLOY_KEY`. **Gitignored.** |
| `.env.example` | Template for `.env`, committed. |

`deploy.sh` accepts only the `DEPLOY_*` keys from `.env.example`, plus
`DEPLOY_ALLOW_PATH_MISMATCH` and `DEPLOY_STRICT_HOSTKEY` (both explained in the
boilerplate's `docs/deploy.md`). It refuses to run when `DEPLOY_REMOTE`'s last folder
isn't named after the site (`30days`), and when `_site/index.html` is missing.

## Updating from the boilerplate

When dfault-boilerplate's deploy files change, copy them again, then:

1. Copy `deploy.sh`, `scripts/deploy-batch.mjs` and `scripts/check-upload.mjs` over this
   project's copies.
2. In `deploy.sh`, add the `sw.js` line back under `UPLOAD_LAST`:

   ```bash
   UPLOAD_LAST+=" --exclude-glob 'sw.js'"
   ```

3. Keep `scripts/site-data.js` as it is (it must still export `loadSiteData()`, returning
   `{ url }`).
4. Compare with the boilerplate's `deploy.sh`: the `sw.js` line must be the only
   difference.
5. `node scripts/deploy-batch.mjs _site` must end with `leak check: clean`, and
   `DRY_RUN=1 ./deploy.sh _site` must change nothing.

## Safety notes

- **`./deploy.sh` deletes.** Its last step makes the server folder identical to `_site/`,
  except the server-only files in `EXCLUDES` (password files, verification files,
  certificate tokens). Add a line there for anything else that is uploaded by hand.
- **Never commit `.env`**, and never write server users or paths into tracked files: this
  repo is public.
- **If the SSH key leaks**, anyone with it gets the SFTP account.

## Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| `Permission denied (publickey…)` at once | The key isn't registered on the server, `DEPLOY_KEY` points at the wrong file, or the key has a passphrase. The tools never ask for a password. |
| `GetPass() failed` | An old `deploy.sh`. This one gives lftp an empty password, so it never asks. |
| `… changed during the wait` / `… changed after the batches were made` | A file in `_site/` was saved during the deploy. The old pages are live with the new files: deploy again soon. |
| `… is dated in the future` | A file's time is ahead of the clock. Save it again, then deploy. |
| `DEPLOY_REMOTE ends in '/x', but site.json says …` | `.env` points at another site's folder. "site.json" means `scripts/site-data.js` here. |
| `deploy.sh: ignoring unknown .env key 'X'` | A typo in a key name in `.env`; the real key then counts as unset. |
| Connection hangs, then works on retry | Domeneshop sometimes throttles a burst of connections. Run it again. |
| `lftp: command not found` | `choco install lftp -y` from an admin PowerShell, or use the additive upload. |
