const assert = require("node:assert/strict");
const test = require("node:test");

test("collapses duplicated channel names and preserves distinct names", async () => {
  const { getDisplayChannelName } = await import("./display-text.mjs");

  assert.equal(getDisplayChannelName("Genius Genius"), "Genius");
  assert.equal(getDisplayChannelName("  Foo   Bar Foo Bar "), "Foo Bar");
  assert.equal(getDisplayChannelName("Dua Lipa"), "Dua Lipa");
  assert.equal(getDisplayChannelName("   "), "Canal no disponible");
});
