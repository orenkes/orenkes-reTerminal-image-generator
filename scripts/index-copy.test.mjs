import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile("public/index.html", "utf8");
assert.match(html, /image\.src = `\.\/current\.png/);
assert.equal(html, await readFile("docs/index.html", "utf8"));
assert.doesNotMatch(html, /iframe/);
