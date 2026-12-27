/*
 * ============================================================
 *  SITE DATA  —  scripts/site-data.js   (helper, not a command)
 * ============================================================
 *
 *  The deploy tools come from the dfault boilerplate unchanged:
 *  deploy.sh, scripts/deploy-batch.mjs and scripts/check-upload.mjs.
 *  In a boilerplate site they read the site's address from
 *  Eleventy's src/_data/site.json, through a loader with this name.
 *
 *  This project has no Eleventy, no src/ and no site.json, so this
 *  file stands in for that loader and simply says what the site is.
 *  It is the only deploy file that differs from the boilerplate's
 *  (deploy.sh adds sw.js to UPLOAD_LAST, see there). When the
 *  boilerplate's deploy files change, copy them over again and keep
 *  this one.
 *
 *  What the tools use from it:
 *    url     the live address. deploy.sh and deploy-batch.mjs check
 *            that DEPLOY_REMOTE's last folder is named after it
 *            (30days), and check-upload.mjs fetches from it.
 *    footer  only checked for template values; a missing footer is
 *            fine.
 *
 *  Where their messages say "site.json", they mean this file.
 *
 *  CommonJS on purpose (module.exports, not export): deploy.sh and
 *  deploy-batch.mjs require() it, and check-upload.mjs imports it.
 * ============================================================
 */

function loadSiteData() {
	return { url: "https://30days.dfault.it" };
}

module.exports = { loadSiteData };
