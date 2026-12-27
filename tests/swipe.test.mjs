/* ============================================================
   swipeTarget — which tab a released swipe lands on.
   index = tab the drag started on, dx = px moved (negative =
   finger went left = towards the next tab), vel = px/ms at
   release. Run every test: node --test
   ============================================================ */

import { test } from "node:test";
import assert from "node:assert/strict";
import { swipeTarget } from "../_site/model.js";

const swipe = (index, dx, vel) => swipeTarget({ index, dx, vel, width: 400, count: 3 });

test("a flick back after a short drag snaps back", () => {
	assert.equal(swipe(1, -40, 0.6), 1);
	assert.equal(swipe(1, 40, -0.6), 1);
});

test("a flick back after a long drag snaps back", () => {
	assert.equal(swipe(1, -150, 0.6), 1);
});

test("a flick the same way as the drag moves to that neighbour", () => {
	assert.equal(swipe(1, -40, -0.6), 2);
	assert.equal(swipe(1, 40, 0.6), 0);
});

test("a flick from about where the drag started follows the flick", () => {
	assert.equal(swipe(1, -4, 0.6), 0);
	assert.equal(swipe(1, 4, -0.6), 2);
});

test("a slow drag past 22% of the width moves; a shorter one snaps back", () => {
	assert.equal(swipe(1, -100, -0.1), 2);
	assert.equal(swipe(1, -50, -0.1), 1);
});

test("never moves past the first or the last tab", () => {
	assert.equal(swipe(0, 40, 0.6), 0);
	assert.equal(swipe(2, -150, -0.9), 2);
});
