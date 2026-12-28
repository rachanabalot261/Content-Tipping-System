// npm run prove: the model checker of the Solidity compiler (SMTChecker) proves a property of contracts/CashBox.sol.
//
// The property is the `assert` in contracts/test/CashBoxProof.sol: the balance is never lower than totalOwed. The proof
// is for all amounts, all receivers and any number of calls in any order, also for calls from inside a payment.
//
// A check that always says "proved" is worth nothing. So the script also shows the compiler some broken versions of the
// cash box, and it only succeeds if none of them is "proved".
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import solc from "solc";

const root = resolve(import.meta.dirname, "..");
const cashBox = readFileSync(join(root, "contracts/CashBox.sol"), "utf8");
const statement = readFileSync(join(root, "contracts/test/CashBoxProof.sol"), "utf8");

const PROVED = "9576"; // the numbers of the compiler's messages
const COUNTEREXAMPLE = "6328";

/** Ask the compiler whether the `assert` holds for this source text of the cash box. */
function check(cashBoxSource) {
  const input = {
    language: "Solidity",
    sources: {
      "contracts/CashBox.sol": { content: cashBoxSource },
      "contracts/test/CashBoxProof.sol": { content: statement },
    },
    settings: {
      outputSelection: { "*": { "*": [] } },
      modelChecker: {
        engine: "chc", // looks at any number of transactions, not only at single functions
        contracts: { "contracts/test/CashBoxProof.sol": ["CashBoxProof"] },
        targets: ["assert"],
        solvers: ["z3"], // z3 is part of the npm package "solc"
        showProvedSafe: true,
        showUnproved: true,
      },
    },
  };
  const messages = JSON.parse(solc.compile(JSON.stringify(input))).errors ?? [];
  const failure = messages.find((message) => message.severity === "error");
  if (failure) throw new Error(failure.formattedMessage);

  const proved = messages.some((message) => message.errorCode === PROVED);
  const doubt = messages.find((message) => message.errorCode === COUNTEREXAMPLE);
  if (proved === (doubt !== undefined)) throw new Error("The compiler gave no clear answer.");
  if (proved) return "proved";
  return doubt.message.includes("happens here") ? "refuted with a counterexample" : "not proved";
}

/** A broken version of the cash box: each text must occur exactly once and is replaced. */
function broken(...changes) {
  let source = cashBox;
  for (let i = 0; i < changes.length; i += 2) {
    const parts = source.split(changes[i]);
    if (parts.length !== 2) throw new Error(`This text must occur exactly once in CashBox.sol: ${changes[i]}`);
    source = parts.join(changes[i + 1]);
  }
  return source;
}

const show = (name, result) => console.log(`${`${name} `.padEnd(58, ".")} ${result}`);

const result = check(cashBox);
show("contracts/CashBox.sol: balance >= totalOwed, always", result);

const brokenVersions = {
  "broken: a payment is not booked": broken("_totalOwed -= amount;", ""),
  "broken: a tip is booked with 1 wei too much": broken("_totalOwed += msg.value;", "_totalOwed += msg.value + 1;"),
  "broken: first pay, then book (re-entrancy)": broken(
    "_totalOwed -= amount;",
    "",
    "require(paid, PaymentFailed(to));",
    "require(paid, PaymentFailed(to)); _totalOwed -= amount;",
  ),
};
const brokenResults = Object.entries(brokenVersions).map(([name, source]) => {
  const answer = check(source);
  show(name, answer);
  return answer;
});

// The proof is about the cash box alone. It carries over to TippingSystem because that contract moves Ether only with
// the two functions of the cash box. So none of the other ways to move Ether may occur in its code.
const code = readFileSync(join(root, "contracts/TippingSystem.sol"), "utf8").replace(/\/\/.*/g, "");
const otherWays = code.match(/\.(call|delegatecall|send|transfer)\b|\b(selfdestruct|assembly|new|value:)/g) ?? [];
show("contracts/TippingSystem.sol: other ways to move Ether", otherWays.length === 0 ? "none" : otherWays.join(", "));

if (result !== "proved" || brokenResults.includes("proved") || otherWays.length > 0) process.exitCode = 1;
