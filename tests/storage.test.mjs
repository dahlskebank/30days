/* ============================================================
   storage.js — what survives a reload and a backup round trip.
   importJSON() runs the same normalize() as load(), so these
   cover both. Run every test: node --test
   ============================================================ */

import { test } from "node:test";
import assert from "node:assert/strict";
import { importJSON, exportJSON } from "../_site/storage.js";
import { defaultState, keyOf, addDays, effectiveToday } from "../_site/model.js";

const TODAY = keyOf(effectiveToday(5));
const daysAgo = (n) => keyOf(addDays(effectiveToday(5), -n));

test("a backup keeps when each task was added and its earlier tiers", () => {
	const s = defaultState();
	const [first, second] = s.groups[0].tasks;
	first.since = daysAgo(3);
	second.past = [{ until: daysAgo(2), tier: "core" }];

	const back = importJSON(exportJSON(s));
	assert.equal(back.groups[0].tasks[0].since, daysAgo(3));
	assert.deepEqual(back.groups[0].tasks[1].past, [{ until: daysAgo(2), tier: "core" }]);
});

test("tasks without history stay without history", () => {
	const back = importJSON(exportJSON(defaultState()));
	const t = back.groups[0].tasks[0];
	assert.equal("since" in t, false);
	assert.equal("past" in t, false);
});

test("malformed loadout history is dropped, not the whole backup", () => {
	const s = defaultState();
	const t = s.groups[0].tasks[0];
	t.since = "last tuesday";
	t.past = [
		{ until: "soon", tier: "core" },
		{ until: daysAgo(4), tier: "gold" },
		"junk",
		{ until: daysAgo(6), tier: "bonus" },
	];
	const back = importJSON(exportJSON(s)).groups[0].tasks[0];
	assert.equal("since" in back, false);
	assert.deepEqual(back.past, [{ until: daysAgo(6), tier: "bonus" }]);
});

test("history entries are put back in date order", () => {
	const s = defaultState();
	s.groups[0].tasks[0].past = [
		{ until: daysAgo(2), tier: "passive" },
		{ until: daysAgo(5), tier: "bonus" },
	];
	const back = importJSON(exportJSON(s)).groups[0].tasks[0];
	assert.deepEqual(back.past.map((p) => p.until), [daysAgo(5), daysAgo(2)]);
});

test("loadout dates in the future are pulled back to today on load", () => {
	const s = defaultState();
	s.groups[0].tasks[0].since = keyOf(addDays(effectiveToday(5), 3));
	const back = importJSON(exportJSON(s)).groups[0].tasks[0];
	assert.equal(back.since, TODAY);
});
