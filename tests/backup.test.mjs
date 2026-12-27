/* ============================================================
   backupSummary — what the import confirm says will be replaced,
   and what replaces it. Run every test: node --test
   ============================================================ */

import { test } from "node:test";
import assert from "node:assert/strict";
import { backupSummary, defaultState } from "../_site/model.js";

test("counts logged days and protocols, and finds the last logged day", () => {
	const s = defaultState();
	s.log = {
		"2026-11-01": ["a"],
		"2026-11-20": ["b", "c"],
		"2026-11-21": [], /* every task unchecked again: nothing logged */
	};
	s.protocols = [{ id: "p1", start: "2026-11-01" }];
	assert.deepEqual(backupSummary(s), { days: 2, protocols: 1, last: "2026-11-20" });
});

test("a fresh state has nothing logged", () => {
	assert.deepEqual(backupSummary(defaultState()), { days: 0, protocols: 0, last: null });
});
