// Long random sequences of actions, right ones and wrong ones, against a small model in JavaScript.
// Before each action the model says whether it must work or which error it must give. After each action the money in
// the contract must be what the model says, to the last wei. At the end everybody takes out everything.
import { expect } from "chai";
import { network } from "hardhat";
import { Wallet } from "ethers";
import { signClaim } from "../lib/claimLink.js";

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const ACTIONS_PER_SEED = 500;

const { ethers, networkHelpers } = await network.create();
const DAY = 24 * 60 * 60;
const NOBODY = ethers.ZeroAddress;
const NAMES =
  "sendTip sendTip withdraw sendTipByLink sendTipByLink claimTip claimTip refundTip refundTip forceEther".split(" ");
const GAS = { gasLimit: 500_000 }; // a fixed limit, so that wrong actions are really executed and not only estimated

/** Pseudo-random numbers (xorshift32). The same seed always gives the same sequence. The seed must not be 0. */
function randomNumbers(seed) {
  let x = seed;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  const below = (limit) => next() % limit;
  return { below, pick: (list) => list[below(list.length)], chance: (percent) => below(100) < percent };
}

/** What the contract should know, in the simplest form. */
class Model {
  credits = new Map(); // address -> wei
  openTips = new Map(); // tip number -> { tipper, deadline, key, amount }
  received = new Map(); // address -> wei that the contract has paid to it
  forced = 0n; // wei that nobody owns
  nextTipId = 1;

  creditOf(address) {
    return this.credits.get(address) ?? 0n;
  }

  receivedBy(address) {
    return this.received.get(address) ?? 0n;
  }

  pay(to, amount) {
    this.received.set(to, this.receivedBy(to) + amount);
  }

  /** All credits and all open tips together. */
  owed() {
    let sum = 0n;
    for (const credit of this.credits.values()) sum += credit;
    for (const tip of this.openTips.values()) sum += tip.amount;
    return sum;
  }
}

/** Four honest people and a thief. `purse` never pays for gas, so its balance shows exactly what the person got. */
async function createPeople(tipping, thief) {
  const signers = await ethers.getSigners();
  const honest = signers.slice(0, 4).map((signer) => ({
    address: signer.address,
    purse: Wallet.createRandom().address,
    send: (name, args, value = 0n) => tipping.connect(signer)[name](...args, { value, ...GAS }),
  }));
  const address = await thief.getAddress();
  const thiefPerson = {
    address,
    purse: address,
    /** The thief is a contract. Whenever it is paid, it repeats the call that has brought the payment. */
    send: (name, args, value = 0n) => {
      const call = tipping.interface.encodeFunctionData(name, args);
      return thief.attack(tipping, call, call, { value, ...GAS });
    },
  };
  return [...honest, thiefPerson];
}

/** One contract, five people, three one-time keys (few, so that keys are often used twice) and a clock. */
async function createWorld(random) {
  const tipping = await ethers.deployContract("TippingSystem");
  const contract = await tipping.getAddress();
  const refusing = await (await ethers.deployContract("RejectingWallet")).getAddress();
  const thief = await ethers.deployContract("ReentrantWallet");
  const people = await createPeople(tipping, thief);
  const keys = [1, 2, 3].map((n) => new Wallet(ethers.id(`one-time key ${n}`)));
  const { chainId } = await ethers.provider.getNetwork();
  const now = await networkHelpers.time.latest();
  return { random, tipping, contract, refusing, thief, chainId, people, keys, now, model: new Model() };
}

const amount = (random) => (random.chance(5) ? 0n : BigInt(random.below(1_000_000_000)) + 1n);

/** Mostly the purse of this person. Sometimes an address that can't be paid, with the error that it must give. */
function chooseReceiver({ random, refusing, contract }, person) {
  if (random.chance(80)) return { to: person.purse, refusal: null };
  if (random.chance(33)) return { to: NOBODY, refusal: "InvalidReceiver" };
  return { to: random.pick([refusing, contract]), refusal: "PaymentFailed" };
}

/** Which tip to claim or to refund. Sometimes the action can't work, and the number may never have been given out. */
function chooseTip({ random, model, now }, isSuitable) {
  const open = [...model.openTips.keys()];
  const select = (condition) => open.filter((tipId) => condition(model.openTips.get(tipId)));
  const atTheEdge = select((tip) => now === tip.deadline || now === tip.deadline + 1); // mistakes hide there
  let numbers = [];
  if (atTheEdge.length > 0) numbers = atTheEdge;
  else if (random.chance(70)) numbers = select(isSuitable);
  else if (random.chance(60)) numbers = open;
  const tipId = numbers.length > 0 ? random.pick(numbers) : random.below(model.nextTipId + 1);
  return { tipId, tip: model.openTips.get(tipId) };
}

/** Each problem is [is it there?, name of the error]. The first one that is there decides, as in the contract. */
function firstProblem(...problems) {
  const problem = problems.find(([isThere]) => isThere);
  return problem === undefined ? null : problem[1];
}

// Each action returns: how to send it, the error it must give (null: it must work), and what it changes in the model.
const actions = {
  sendTip({ random, contract, people, model }) {
    const person = random.pick(people);
    const creator = random.chance(8) ? random.pick([NOBODY, contract]) : random.pick(people).address;
    const value = amount(random);
    return {
      send: () => person.send("sendTip", [creator, "video", "hello"], value),
      error: firstProblem(
        [creator === NOBODY || creator === contract, "InvalidReceiver"],
        [creator === person.address, "CannotTipYourself"],
        [value === 0n, "NoEtherSent"],
      ),
      apply() {
        model.credits.set(creator, model.creditOf(creator) + value);
        model.nextTipId++;
      },
    };
  },

  withdraw(world) {
    const { random, people, model } = world;
    const person = random.pick(people);
    const { to, refusal } = chooseReceiver(world, person);
    const credit = model.creditOf(person.address);
    return {
      send: () => person.send("withdraw", [to]),
      error: firstProblem([credit === 0n, "NothingToWithdraw"], [refusal !== null, refusal]),
      apply() {
        model.credits.delete(person.address);
        model.pay(to, credit);
      },
    };
  },

  sendTipByLink({ random, people, keys, now, model }) {
    const person = random.pick(people);
    const key = random.chance(5) ? null : random.pick(keys);
    const wrongDeadline = random.chance(10);
    const deadline = wrongDeadline
      ? random.pick([now - 1, now, now + 365 * DAY + 1, now * 1000])
      : now + random.pick([1, 3600, DAY, 7 * DAY, 365 * DAY]);
    const value = amount(random);
    return {
      send: () => person.send("sendTipByLink", [key?.address ?? NOBODY, deadline, "video", "hello"], value),
      error: firstProblem(
        [key === null, "InvalidClaimKey"],
        [wrongDeadline, "InvalidDeadline"],
        [value === 0n, "NoEtherSent"],
      ),
      apply() {
        model.openTips.set(model.nextTipId, { tipper: person, deadline, key, amount: value });
        model.nextTipId++;
      },
    };
  },

  async claimTip(world) {
    const { random, contract, chainId, people, keys, now, model } = world;
    const { tipId, tip } = chooseTip(world, (tip) => now <= tip.deadline);
    const creator = random.pick(people);
    const sender = random.chance(50) ? creator : random.pick(people); // anybody can send the claim
    const { to, refusal } = chooseReceiver(world, creator);
    const key = tip?.key ?? keys[0];
    const right = { chainId, contract, tipId, receiver: to };
    const wrong = random.pick([
      [key, { ...right, receiver: people.find((person) => person.purse !== to).purse }], // signed for somebody else
      [key, { ...right, tipId: tipId + 1 }],
      [key, { ...right, chainId: 1 }],
      [key, { ...right, contract: NOBODY }],
      [keys.find((other) => other !== key), right],
    ]);
    const cheat = random.chance(20);
    const signature = await signClaim(...(cheat ? wrong : [key, right]));
    return {
      send: () => sender.send("claimTip", [tipId, to, signature]),
      error: firstProblem(
        [tip === undefined, "TipNotOpen"],
        [now > tip?.deadline, "ClaimPeriodOver"],
        [cheat, "WrongSignature"],
        [refusal !== null, refusal],
      ),
      apply() {
        model.openTips.delete(tipId);
        model.pay(to, tip.amount);
      },
    };
  },

  refundTip(world) {
    const { random, people, now, model } = world;
    const { tipId, tip } = chooseTip(world, (tip) => now > tip.deadline);
    const person = tip && random.chance(80) ? tip.tipper : random.pick(people);
    const { to, refusal } = chooseReceiver(world, person);
    return {
      send: () => person.send("refundTip", [tipId, to]),
      error: firstProblem(
        [tip === undefined, "TipNotOpen"],
        [person !== tip?.tipper, "NotTheTipper"],
        [now <= tip?.deadline, "ClaimPeriodNotOver"],
        [refusal !== null, refusal],
      ),
      apply() {
        model.openTips.delete(tipId);
        model.pay(to, tip.amount);
      },
    };
  },

  async forceEther({ random, contract, model }) {
    const value = amount(random);
    const [signer] = await ethers.getSigners();
    return {
      // A contract that only consists of PUSH20 <address>, SELFDESTRUCT pushes its Ether into the tipping contract.
      send: () => signer.sendTransaction({ data: ethers.concat(["0x73", contract, "0xff"]), value, ...GAS }),
      error: null,
      apply() {
        model.forced += value;
      },
    };
  },
};

/** Let some time pass. Sometimes stop exactly at the next deadline or one second later. */
async function passTime(world) {
  const { random, model } = world;
  const deadlines = [...model.openTips.values()].map((tip) => tip.deadline).filter((deadline) => deadline > world.now);
  if (deadlines.length > 0 && random.chance(10)) world.now = Math.min(...deadlines) + random.below(2);
  else world.now += random.pick([1, 1, 60, 600, 3600]);
  await networkHelpers.time.setNextBlockTimestamp(world.now);
}

/** Send one action, and compare its result and the money in the contract with the model. */
async function perform({ tipping, model }, action) {
  if (action.error === null) {
    await action.send();
    action.apply();
  } else {
    await expect(action.send()).to.be.revertedWithCustomError(tipping, action.error);
  }
  expect(await tipping.totalOwed()).to.equal(model.owed(), "totalOwed");
  expect(await ethers.provider.getBalance(tipping)).to.equal(model.owed() + model.forced, "balance of the contract");
}

/** Compare what each person can withdraw, and what each person has got so far, with the model. */
async function comparePeople({ tipping, people, model }) {
  for (const [i, { address, purse }] of people.entries()) {
    expect(await tipping.credits(address)).to.equal(model.creditOf(address), `credit of person ${i}`);
    expect(await ethers.provider.getBalance(purse)).to.equal(model.receivedBy(purse), `purse of person ${i}`);
  }
}

/** The end of each sequence: is the money that the contract owes really there for everybody? */
async function everybodyTakesOutEverything(world) {
  const { tipping, contract, thief, chainId, people, model } = world;
  const mustWork = async (person, name, args, apply) => {
    await networkHelpers.time.setNextBlockTimestamp(world.now);
    await perform(world, { send: () => person.send(name, args), error: null, apply });
  };

  for (const person of people) {
    const credit = model.creditOf(person.address);
    if (credit === 0n) continue;
    world.now++;
    await mustWork(person, "withdraw", [person.purse], () => {
      model.credits.delete(person.address);
      model.pay(person.purse, credit);
    });
  }
  for (const [tipId, tip] of [...model.openTips]) {
    const receiver = tip.tipper.purse; // it doesn't matter who gets the tip here
    const signature = await signClaim(tip.key, { chainId, contract, tipId, receiver });
    world.now++;
    const [name, args] =
      world.now <= tip.deadline ? ["claimTip", [tipId, receiver, signature]] : ["refundTip", [tipId, receiver]];
    await mustWork(tip.tipper, name, args, () => {
      model.openTips.delete(tipId);
      model.pay(receiver, tip.amount);
    });
  }

  await comparePeople(world);
  expect(await tipping.totalOwed()).to.equal(0);
  expect(await ethers.provider.getBalance(tipping)).to.equal(model.forced);

  expect(await thief.attempts()).to.be.above(10);
  expect(await thief.secondCallWorked()).to.equal(false);
  expect(await thief.sawWrongBooks()).to.equal(false);
}

describe("Random sequences against a model", function () {
  this.timeout(120_000);
  const results = new Map(); // "action: result" -> how often

  for (const seed of SEEDS) {
    it(`seed ${seed}: ${ACTIONS_PER_SEED} actions, then everybody takes out everything`, async () => {
      const random = randomNumbers(seed);
      const world = await createWorld(random);
      for (let i = 1; i <= ACTIONS_PER_SEED; i++) {
        await passTime(world);
        const name = random.pick(NAMES);
        const action = await actions[name](world);
        try {
          await perform(world, action);
          if (i % 10 === 0) await comparePeople(world);
        } catch (error) {
          error.message = `seed ${seed}, action ${i} (${name}, must ${action.error ?? "work"}): ${error.message}`;
          throw error;
        }
        const result = `${name}: ${action.error ?? "worked"}`;
        results.set(result, (results.get(result) ?? 0) + 1);
      }
      await everybodyTakesOutEverything(world);
    });
  }

  it("has seen every function at work and every error of the contract", async () => {
    const seen = (ending) => {
      let sum = 0;
      for (const [result, count] of results) if (result.endsWith(ending)) sum += count;
      return sum;
    };
    for (const name of Object.keys(actions)) expect(seen(`${name}: worked`), name).to.be.above(100);

    const { interface: abi } = await ethers.getContractFactory("TippingSystem");
    abi.forEachError(({ name }) => {
      const fromOpenZeppelin = name.startsWith("ECDSA") || name === "InvalidShortString" || name === "StringTooLong";
      if (!fromOpenZeppelin) expect(seen(`: ${name}`), name).to.be.above(10);
    });
    const total = SEEDS.length * ACTIONS_PER_SEED;
    console.log(`      ${total} actions: ${seen(": worked")} worked, the others gave the error that they must give`);
  });
});
