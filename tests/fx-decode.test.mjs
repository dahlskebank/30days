/* ============================================================
   fx.decode — the ~300ms scramble on panel titles must always
   settle on the real text. Node's mock timers stand in for the
   300ms; a plain object stands in for the element (decode only
   reads and writes textContent). Run every test: node --test
   ============================================================ */

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { decode, cancelDecode } from "../_site/fx.js";

function withTimers(fn) {
	return () => {
		mock.timers.enable({ apis: ["setInterval"] });
		try {
			fn();
		} finally {
			mock.timers.reset();
		}
	};
}

test("decoding again mid-scramble still settles on the real text", withTimers(() => {
	const el = { textContent: "Loadout" };
	decode(el);
	mock.timers.tick(100);
	assert.notEqual(el.textContent, "Loadout"); /* mid-scramble */
	decode(el); /* e.g. Loadout closed and reopened within 300ms */
	mock.timers.tick(400);
	assert.equal(el.textContent, "Loadout");
}));

test("a decode after a finished one uses the element's new text", withTimers(() => {
	const el = { textContent: "Loadout" };
	decode(el);
	mock.timers.tick(400);
	el.textContent = "System";
	decode(el);
	mock.timers.tick(400);
	assert.equal(el.textContent, "System");
}));

test("a decode after cancelDecode uses the element's new text", withTimers(() => {
	const el = { textContent: "AUGMENTED" };
	decode(el);
	mock.timers.tick(100);
	cancelDecode(el);
	el.textContent = "CHARGED";
	decode(el);
	mock.timers.tick(400);
	assert.equal(el.textContent, "CHARGED");
}));
