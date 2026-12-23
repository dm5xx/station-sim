'use strict';

/** Entries a list kept for tests may hold. The simulator also runs for weeks (SSA2's built-in simulator). */
const MAX_KEPT = 5000;

/** Appends `item`; a list beyond MAX_KEPT loses its oldest fifth, so it stays bounded and cheap to append to. */
function keep(list, item) {
  list.push(item);
  if (list.length > MAX_KEPT) list.splice(0, MAX_KEPT / 5);
}

module.exports = { keep, MAX_KEPT };
