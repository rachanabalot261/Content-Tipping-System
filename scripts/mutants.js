// npm run mutants: are the tests good enough to notice mistakes?
// This script puts one mistake at a time into a copy of the project and runs the tests there. A mistake that no test
// notices would show a gap in the tests. `npm run mutants 7 12` runs only these two.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { mistakes } from "./mistakes.js";

const TESTS = ["test/TippingSystem.test.js", "test/attacks.test.js", "test/random.test.js"];
const COPIES = 2; // so many copies are tested at the same time
const root = resolve(import.meta.dirname, "..");
const workshop = join(root, ".mutants");

/** Copy the project and put the mistake in. The copy needs no node_modules: Node finds the ones of the project. */
function prepareCopy(folder, changes) {
  for (const part of ["contracts", "lib", "test", "hardhat.config.js", "package.json"]) {
    rmSync(join(folder, part), { recursive: true, force: true });
    cpSync(join(root, part), join(folder, part), { recursive: true });
  }
  for (const [file, right, wrong] of changes) {
    const parts = readFileSync(join(folder, file), "utf8").replaceAll("\r\n", "\n").split(right);
    if (parts.length !== 2) throw new Error(`${parts.length - 1} times instead of once in ${file}: ${right}`);
    writeFileSync(join(folder, file), parts.join(wrong));
  }
}

/** Run the tests in the copy until one fails. Returns the name of this test, or null if all tests pass. */
function runTests(folder) {
  const hardhat = join(root, "node_modules/hardhat/dist/src/cli.js");
  const child = spawn(process.execPath, [hardhat, "test", "mocha", "--bail", ...TESTS], { cwd: folder });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  return new Promise((done, fail) => {
    child.on("close", (code) => {
      if (code === 0) return done(null);
      const failure = output.match(/ 1 failing\s+1\) (.+)\n\s+(.+):\n/);
      if (failure === null) return fail(new Error(`The tests did not even start:\n${output.slice(-3000)}`));
      done(`${failure[1].trim()}: ${failure[2].trim()}`);
    });
  });
}

const wanted = process.argv.slice(2).map(Number);
const jobs = Object.entries(mistakes)
  .map(([name, changes], i) => ({ number: i + 1, name, changes }))
  .filter(({ number }) => wanted.length === 0 || wanted.includes(number));
const queue = [{ number: 0, name: "no mistake at all", changes: [] }, ...jobs];
const notNoticed = [];

async function work(copy) {
  const folder = join(workshop, `copy-${copy}`);
  mkdirSync(folder, { recursive: true });
  while (queue.length > 0) {
    const { number, name, changes } = queue.shift();
    prepareCopy(folder, changes);
    const failedTest = await runTests(folder);
    if (number === 0 && failedTest !== null) throw new Error(`A test fails without any mistake: ${failedTest}`);
    if (number > 0 && failedTest === null) notNoticed.push(number);
    const result = failedTest !== null ? `noticed by "${failedTest}"` : number === 0 ? "all tests pass" : "NOT NOTICED";
    console.log(`${String(number).padStart(2)}. ${name}\n      ${result}`);
  }
}

try {
  await Promise.all(Array.from({ length: COPIES }, (_, i) => work(i + 1)));
  console.log(`\n${jobs.length} mistakes, ${jobs.length - notNoticed.length} noticed`);
  if (notNoticed.length > 0) process.exitCode = 1;
} finally {
  rmSync(workshop, { recursive: true, force: true });
}
