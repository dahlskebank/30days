/* ============================================================
   Loadout history — a loadout change applies from the day it is
   made, never to days already lived.

   Run every test:  node --test tests/
   (Node's built-in test runner — no packages, no package.json.)
   ============================================================ */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as model from "../_site/model.js";

const { keyOf, addDays, effectiveToday, dayStats, protocolStatus, currentStreak } = model;

const TODAY = keyOf(effectiveToday(5));
const daysAgo = (n) => keyOf(addDays(effectiveToday(5), -n));

/* one group, rollover 05:00, tracked for the last 60 days */
function makeState({ tasks, log = {}, protocols = [] }) {
	return {
		schema: 1,
		rolloverHour: 5,
		groups: [{ id: "g1", name: "Group", tasks }],
		log,
		protocols,
		earliest: daysAgo(60),
	};
}

/* a protocol that started 11 days ago with task "a" done every day:
   today is day 12, days 1–11 are committed and clean */
function cleanRun(tasks) {
	const log = {};
	for (let i = 1; i <= 11; i++) log[daysAgo(i)] = ["a"];
	return makeState({ tasks, log, protocols: [{ id: "p1", start: daysAgo(11) }] });
}

/* ---------- grading ---------- */

test("a task added today does not count on days before it existed", () => {
	const s = makeState({
		tasks: [
			{ id: "a", label: "A", tier: "core" },
			{ id: "n", label: "New", tier: "core", since: TODAY },
		],
		log: { [daysAgo(1)]: ["a"] },
	});
	assert.equal(dayStats(s, daysAgo(1)).coreTotal, 1);
	assert.equal(dayStats(s, daysAgo(1)).ratio, 1);
	assert.equal(dayStats(s, TODAY).coreTotal, 2);
});

test("days before a tier change are graded with the old tier", () => {
	const s = makeState({
		tasks: [
			{ id: "a", label: "A", tier: "core" },
			{ id: "b", label: "B", tier: "core", past: [{ until: TODAY, tier: "bonus" }] },
		],
		log: { [daysAgo(1)]: ["a"] },
	});
	const yesterday = dayStats(s, daysAgo(1));
	assert.equal(yesterday.coreTotal, 1);
	assert.equal(yesterday.bonusTotal, 1);
	assert.equal(yesterday.ratio, 1);
	assert.equal(dayStats(s, TODAY).coreTotal, 2);
});

/* ---------- the reported bug: three loadout actions ---------- */

test("+ Add task on day 12 keeps a clean protocol ACTIVE and the streak intact", () => {
	const s = cleanRun([{ id: "a", label: "A", tier: "core" }]);
	s.groups[0].tasks.push(model.newTask(TODAY));
	const st = protocolStatus(s, s.protocols[0]);
	assert.equal(st.status, "ACTIVE");
	assert.equal(st.failIdx, -1);
	assert.equal(currentStreak(s), 11);
});

test("promoting a task to core on day 12 keeps a clean protocol ACTIVE", () => {
	const s = cleanRun([
		{ id: "a", label: "A", tier: "core" },
		{ id: "b", label: "B", tier: "bonus" },
	]);
	model.setTier(s.groups[0].tasks[1], "core", TODAY);
	assert.equal(protocolStatus(s, s.protocols[0]).status, "ACTIVE");
	assert.equal(dayStats(s, TODAY).coreTotal, 2);
});

test("Restore standard loadout on day 12 keeps a clean protocol ACTIVE", () => {
	const s = cleanRun([]);
	s.groups = model.stdGroups();
	/* the run so far: every core task but squats, which was deleted */
	s.groups[0].tasks = s.groups[0].tasks.filter((t) => t.id !== "std_squats");
	const coreIds = model.tierTasks(s.groups, "core").map((t) => t.id);
	for (let i = 1; i <= 11; i++) s.log[daysAgo(i)] = coreIds;

	assert.equal(model.restoreStandard(s, TODAY), 1);
	assert.equal(protocolStatus(s, s.protocols[0]).status, "ACTIVE");
	const squats = model.allTasks(s.groups).find((t) => t.id === "std_squats");
	assert.equal(squats.since, TODAY);
});

/* ---------- the helpers app.js calls ---------- */

test("newTask is a core task stamped with the day it was added", () => {
	const t = model.newTask(TODAY);
	assert.equal(t.tier, "core");
	assert.equal(t.label, "New task");
	assert.equal(t.since, TODAY);
	assert.ok(t.id);
});

test("demoting a core task does not rewrite days already lived", () => {
	const s = makeState({
		tasks: [
			{ id: "a", label: "A", tier: "core" },
			{ id: "b", label: "B", tier: "core" },
		],
		log: { [daysAgo(1)]: ["a"] },
	});
	model.setTier(s.groups[0].tasks[1], "bonus", TODAY);
	assert.equal(dayStats(s, daysAgo(1)).ratio, 0.5);
	assert.equal(dayStats(s, TODAY).coreTotal, 1);
});

test("cycling a tier back to where it started today leaves no history", () => {
	const t = { id: "b", label: "B", tier: "core" };
	model.setTier(t, "bonus", TODAY);
	model.setTier(t, "passive", TODAY);
	model.setTier(t, "core", TODAY);
	assert.equal(t.tier, "core");
	assert.equal(t.past, undefined);
});

test("changing the tier of a task added today records no history", () => {
	const t = model.newTask(TODAY);
	model.setTier(t, "bonus", TODAY);
	assert.equal(t.tier, "bonus");
	assert.equal(t.past, undefined);
});

test("tier changes on different days stack in date order", () => {
	const t = { id: "b", label: "B", tier: "core" };
	model.setTier(t, "bonus", daysAgo(5));
	model.setTier(t, "passive", daysAgo(2));
	assert.equal(model.tierOn(t, daysAgo(6)), "core");
	assert.equal(model.tierOn(t, daysAgo(5)), "bonus");
	assert.equal(model.tierOn(t, daysAgo(3)), "bonus");
	assert.equal(model.tierOn(t, daysAgo(2)), "passive");
	assert.equal(model.tierOn(t, TODAY), "passive");
});

test("tierOn is null on days before the task existed", () => {
	const t = { id: "n", label: "N", tier: "core", since: daysAgo(2) };
	assert.equal(model.tierOn(t, daysAgo(3)), null);
	assert.equal(model.tierOn(t, daysAgo(2)), "core");
});

/* ---------- rollover moved back a day ---------- */

test("loadout dates later than today are pulled back to today", () => {
	const tomorrow = keyOf(addDays(effectiveToday(5), 1));
	const groups = [{ id: "g1", name: "G", tasks: [
		{ id: "n", label: "N", tier: "core", since: tomorrow },
		{ id: "b", label: "B", tier: "core", past: [{ until: tomorrow, tier: "bonus" }] },
	] }];
	model.clampLoadoutDates(groups, TODAY);
	const [n, b] = groups[0].tasks;
	assert.equal(n.since, TODAY);
	assert.deepEqual(b.past, [{ until: TODAY, tier: "bonus" }]);
	assert.equal(model.tierOn(n, TODAY), "core");
	assert.equal(model.tierOn(b, TODAY), "core");
});
