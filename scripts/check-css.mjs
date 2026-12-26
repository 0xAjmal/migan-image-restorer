import fs from "node:fs";
import path from "node:path";

const cssPath = path.resolve(process.cwd(), "src/style.css");
const source = fs.readFileSync(cssPath, "utf8");

if (/^(?:<<<<<<<|>>>>>>>)/m.test(source)) {
  console.error("FAIL: Merge conflict marker found in src/style.css");
  process.exit(1);
}

let depth = 0;
let minDepth = 0;
let maxDepth = 0;
let openCount = 0;
let closeCount = 0;

for (let i = 0; i < source.length; i += 1) {
  const ch = source[i];
  if (ch === "{") {
    openCount += 1;
    depth += 1;
    if (depth > maxDepth) maxDepth = depth;
  } else if (ch === "}") {
    closeCount += 1;
    depth -= 1;
    if (depth < minDepth) minDepth = depth;
  }
}

if (depth !== 0 || minDepth < 0) {
  console.error(
    `FAIL: Unbalanced braces in src/style.css (open=${openCount}, close=${closeCount}, finalDepth=${depth}, minDepth=${minDepth})`
  );
  process.exit(1);
}

console.log(
  `PASS: src/style.css braces balanced (open=${openCount}, close=${closeCount}, maxDepth=${maxDepth})`
);
