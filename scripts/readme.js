// npm run readme: does README.md show what `npm run demo` and `npm run gas` really print?
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const readme = readFileSync(join(root, "README.md"), "utf8").replaceAll("\r\n", "\n");
const hardhat = (...args) =>
  execFileSync(process.execPath, [join(root, "node_modules/hardhat/dist/src/cli.js"), ...args], {
    cwd: root,
    encoding: "utf8",
  });

hardhat("build");
for (const name of ["demo", "gas"]) {
  const output = hardhat("run", "--no-compile", `scripts/${name}.js`).trim();
  const same = readme.includes(output);
  console.log(`npm run ${name}: ${same ? "README.md shows exactly this output" : "README.md is out of date"}`);
  if (!same) console.log(`\n${output}\n`);
  if (!same) process.exitCode = 1;
}
