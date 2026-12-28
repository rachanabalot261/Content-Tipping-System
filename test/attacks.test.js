// Attacks, played with real attacker contracts, a real waiting list of transactions and a second chain.
import { expect } from "chai";
import { network } from "hardhat";
import { createOneTimeKey, signClaim } from "../lib/claimLink.js";

const { ethers, networkHelpers, provider } = await network.create();
const { loadFixture, time } = networkHelpers;

const ETHER = ethers.parseEther("1");
const GWEI = 10n ** 9n;
const DAY = 24 * 60 * 60;

/** The encoded call, for contract wallets that have to send it. */
const call = (tipping, name, args) => tipping.interface.encodeFunctionData(name, args);

async function deploy() {
  const [alice, bob, carol, mallory] = await ethers.getSigners();
  const tipping = await ethers.deployContract("TippingSystem");
  const { chainId } = await ethers.provider.getNetwork();
  const contract = await tipping.getAddress();
  return { tipping, alice, bob, carol, mallory, chainId, contract };
}

/** Alice has sent 1 Ether by link to Carol. The tip has number 1. */
async function withOpenTip() {
  const all = await deploy();
  const oneTimeKey = createOneTimeKey();
  const deadline = (await time.latest()) + 7 * DAY;
  await all.tipping.connect(all.alice).sendTipByLink(oneTimeKey, deadline, "video-42", "", { value: ETHER });
  const claim = { chainId: all.chainId, contract: all.contract, tipId: 1, receiver: all.carol.address };
  return { ...all, oneTimeKey, deadline, claim };
}

describe("Attack: call back during a payment (re-entrancy)", () => {
  /** The contract owes the thief 1 Ether in each of the three ways, and it holds 10 Ether for Bob. */
  async function withThief() {
    const { tipping, alice, bob, chainId, contract } = await deploy();
    const thief = await ethers.deployContract("ReentrantWallet");
    const receiver = await thief.getAddress();
    const oneTimeKey = createOneTimeKey();
    const now = await time.latest();

    await tipping.connect(alice).sendTip(bob, "", "", { value: 10n * ETHER });
    await tipping.connect(alice).sendTip(thief, "", "", { value: ETHER });
    await tipping.connect(alice).sendTipByLink(oneTimeKey, now + 30 * DAY, "", "", { value: ETHER }); // tip 3
    await thief.execute(tipping, call(tipping, "sendTipByLink", [oneTimeKey.address, now + DAY, "", ""]), {
      value: ETHER, // tip 4, sent by the thief itself
    });
    await time.increase(2 * DAY); // now tip 3 can be claimed, and tip 4 can be refunded

    const signature = await signClaim(oneTimeKey, { chainId, contract, tipId: 3, receiver });
    const calls = {
      withdraw: call(tipping, "withdraw", [receiver]),
      claimTip: call(tipping, "claimTip", [3, receiver, signature]),
      refundTip: call(tipping, "refundTip", [4, receiver]),
    };
    return { tipping, bob, thief, calls };
  }

  for (const first of ["withdraw", "claimTip", "refundTip"]) {
    for (const second of ["withdraw", "claimTip", "refundTip"]) {
      it(`${second} from inside the payment of ${first} gives the thief no extra money`, async () => {
        const { tipping, bob, thief, calls } = await loadFixture(withThief);

        await thief.attack(tipping, calls[first], calls[second]);

        // The same call a second time must fail. A different call is only another way to the thief's own money.
        expect(await thief.attempts()).to.equal(1);
        expect(await thief.secondCallWorked()).to.equal(first !== second);
        expect(await thief.sawWrongBooks()).to.equal(false);
        expect(await ethers.provider.getBalance(thief)).to.equal(first === second ? ETHER : 2n * ETHER);
        expect(await ethers.provider.getBalance(tipping)).to.equal(await tipping.totalOwed());
        await expect(tipping.connect(bob).withdraw(bob)).to.changeEtherBalance(ethers, bob, 10n * ETHER);
      });
    }
  }
});

describe("Trouble with receivers", () => {
  it("a wallet that needs more than 2300 gas: the old version can't pay it, the new one can", async () => {
    const { tipping, alice, bob } = await loadFixture(deploy);
    const old = await ethers.deployContract("OldProject");
    const wallet = await ethers.deployContract("CountingWallet");

    await expect(old.connect(alice).sendTip(bob, "", "", { value: ETHER })).to.changeEtherBalance(ethers, bob, ETHER);
    await expect(old.connect(alice).sendTip(wallet, "", "", { value: ETHER })).to.be.revertedWithoutReason(ethers);

    await tipping.connect(alice).sendTip(wallet, "", "", { value: ETHER });
    await expect(wallet.execute(tipping, call(tipping, "withdraw", [await wallet.getAddress()]))).to.changeEtherBalance(
      ethers,
      wallet,
      ETHER,
    );
    expect(await wallet.payments()).to.equal(1);
  });

  it("a wallet that refuses all Ether blocks only itself, and can still name another address", async () => {
    const { tipping, alice, bob, carol, chainId, contract } = await loadFixture(deploy);
    const wallet = await ethers.deployContract("RejectingWallet");
    const self = await wallet.getAddress();
    const oneTimeKey = createOneTimeKey();
    const deadline = (await time.latest()) + DAY;
    const sign = (receiver) => signClaim(oneTimeKey, { chainId, contract, tipId: 3, receiver });

    await tipping.connect(alice).sendTip(wallet, "", "", { value: ETHER }); // tip 1
    await tipping.connect(alice).sendTip(bob, "", "", { value: ETHER }); // tip 2
    await tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "", { value: ETHER }); // tip 3
    await wallet.execute(tipping, call(tipping, "sendTipByLink", [oneTimeKey.address, deadline, "", ""]), {
      value: ETHER, // tip 4
    });

    // Each kind of payment to the refusing wallet fails ...
    const refused = async (tx) => expect(tx).to.be.revertedWithCustomError(tipping, "PaymentFailed").withArgs(self);
    await refused(wallet.execute(tipping, call(tipping, "withdraw", [self])));
    await refused(tipping.claimTip(3, self, await sign(self)));
    // ... nobody else notices ...
    await expect(tipping.connect(bob).withdraw(bob)).to.changeEtherBalance(ethers, bob, ETHER);
    // ... and no money is lost, because each payment can go to another address.
    const paysCarol = async (tx) => expect(tx).to.changeEtherBalance(ethers, carol, ETHER);
    await paysCarol(wallet.execute(tipping, call(tipping, "withdraw", [carol.address])));
    await paysCarol(tipping.claimTip(3, carol, await sign(carol.address)));
    await time.increaseTo(deadline + 1);
    await refused(wallet.execute(tipping, call(tipping, "refundTip", [4, self])));
    await paysCarol(wallet.execute(tipping, call(tipping, "refundTip", [4, carol.address])));
    expect(await ethers.provider.getBalance(tipping)).to.equal(0);
  });

  it("a flood of tiny tips doesn't make the withdrawal more expensive", async () => {
    const { tipping, alice, bob, carol, mallory } = await loadFixture(deploy);
    const gasOf = async (tx) => (await (await tx).wait()).gasUsed;

    await tipping.connect(alice).sendTip(bob, "", "", { value: 1n });
    for (let i = 0; i < 50; i++) await tipping.connect(mallory).sendTip(carol, "", "", { value: 1n });
    await tipping.connect(alice).sendTip(mallory, "", "", { value: 1n }); // stays, so that both leave some money behind

    const afterOneTip = await gasOf(tipping.connect(bob).withdraw(alice));
    const afterFiftyTips = await gasOf(tipping.connect(carol).withdraw(alice));
    expect(afterFiftyTips).to.equal(afterOneTip);
  });
});

describe("Attack: force Ether into the contract", () => {
  it("the forced Ether belongs to nobody and changes nothing for the others", async () => {
    const { tipping, alice, bob, mallory, contract } = await loadFixture(deploy);
    await tipping.connect(alice).sendTip(bob, "", "", { value: ETHER });

    // The contract refuses plain payments. But a contract that destroys itself can push its Ether anywhere, and
    // nobody can refuse. This attacker consists of two instructions: PUSH20 <address>, SELFDESTRUCT.
    await mallory.sendTransaction({ data: ethers.concat(["0x73", contract, "0xff"]), value: 5n * ETHER });

    expect(await ethers.provider.getBalance(tipping)).to.equal(6n * ETHER);
    expect(await tipping.totalOwed()).to.equal(ETHER);
    await expect(tipping.connect(bob).withdraw(bob)).to.changeEtherBalance(ethers, bob, ETHER);
    await expect(tipping.connect(mallory).withdraw(mallory)).to.be.revertedWithCustomError(
      tipping,
      "NothingToWithdraw",
    );
    expect(await ethers.provider.getBalance(tipping)).to.equal(5n * ETHER); // locked for ever
  });
});

describe("Attack: steal a claim from the waiting list (front-running)", () => {
  /**
   * The victim's transaction waits to be executed. The thief reads it there, as everybody can, and sends an own
   * version with a higher fee, which is executed first. Returns the status of both (1: worked, 0: undone).
   */
  async function overtake(contract, sendVictimsClaim, sendCopy) {
    const fee = (tip) => ({ maxPriorityFeePerGas: tip * GWEI, maxFeePerGas: 500n * GWEI, gasLimit: 300_000 });
    await provider.request({ method: "evm_setAutomine", params: [false] });
    try {
      const victims = await sendVictimsClaim(fee(1n));
      const [waiting] = await provider.request({ method: "eth_pendingTransactions" });
      const copy = await sendCopy(contract.interface.parseTransaction({ data: waiting.input }).args, fee(100n));
      await networkHelpers.mine();

      const receiptOf = (tx) => ethers.provider.getTransactionReceipt(tx.hash);
      const first = await receiptOf(copy);
      const second = await receiptOf(victims);
      expect(first.blockNumber).to.equal(second.blockNumber);
      expect([first.index, second.index]).to.deep.equal([0, 1]); // the thief was first
      return { thief: first.status, victim: second.status };
    } finally {
      await provider.request({ method: "evm_setAutomine", params: [true] });
    }
  }

  it("works against a plain secret, the design that is NOT used here", async () => {
    const { alice, carol, mallory } = await loadFixture(deploy);
    const naive = await ethers.deployContract("NaiveSecretTip");
    const secret = ethers.id("the secret in the link");
    await naive.connect(alice).tip(ethers.keccak256(secret), { value: ETHER });
    const before = await ethers.provider.getBalance(mallory);

    const status = await overtake(
      naive,
      (fee) => naive.connect(carol).claim(secret, carol, fee),
      (seen, fee) => naive.connect(mallory).claim(seen.secret, mallory, fee),
    );

    expect(status).to.deep.equal({ thief: 1, victim: 0 });
    expect(await ethers.provider.getBalance(mallory)).to.be.above(before + (ETHER * 9n) / 10n); // 1 Ether minus gas
  });

  it("fails here: a claim that was seen can't be redirected to another receiver", async () => {
    const { tipping, carol, mallory, oneTimeKey, claim } = await loadFixture(withOpenTip);
    const receiver = ethers.Wallet.createRandom().address; // Carol's new and empty wallet
    const signature = await signClaim(oneTimeKey, { ...claim, receiver });

    const status = await overtake(
      tipping,
      (fee) => tipping.connect(carol).claimTip(1, receiver, signature, fee),
      (seen, fee) => tipping.connect(mallory).claimTip(seen.tipId, mallory, seen.signature, fee),
    );

    expect(status).to.deep.equal({ thief: 0, victim: 1 });
    expect(await ethers.provider.getBalance(receiver)).to.equal(ETHER);
    await expect(tipping.connect(mallory).claimTip(1, mallory, signature)).to.be.revertedWithCustomError(
      tipping,
      "TipNotOpen",
    );
  });

  it("the reason of the refusal is the signature", async () => {
    const { tipping, mallory, oneTimeKey, claim } = await loadFixture(withOpenTip);

    await expect(
      tipping.connect(mallory).claimTip(1, mallory, await signClaim(oneTimeKey, claim)),
    ).to.be.revertedWithCustomError(tipping, "WrongSignature");
  });
});

describe("Attack: use a claim again (replay)", () => {
  it("not for another tip, even if a careless tipper used the same key twice", async () => {
    const { tipping, alice, carol, oneTimeKey, deadline, claim } = await loadFixture(withOpenTip);
    await tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "", { value: ETHER }); // tip 2, same key
    const signature = await signClaim(oneTimeKey, claim);
    await tipping.claimTip(1, carol, signature);

    await expect(tipping.claimTip(2, carol, signature)).to.be.revertedWithCustomError(tipping, "WrongSignature");
  });

  it("not in another copy of the contract", async () => {
    const { alice, carol, oneTimeKey, deadline, claim } = await loadFixture(withOpenTip);
    const copy = await ethers.deployContract("TippingSystem");
    await copy.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "", { value: ETHER }); // also tip 1

    await expect(copy.claimTip(1, carol, await signClaim(oneTimeKey, claim))).to.be.revertedWithCustomError(
      copy,
      "WrongSignature",
    );
  });

  it("not on another chain, even if contract address, tip number and key are the same there", async () => {
    const oneTimeKey = createOneTimeKey();
    const setUp = async (chainId) => {
      const chain = await network.create({ override: { chainId } });
      const [alice, carol] = await chain.ethers.getSigners();
      const tipping = await chain.ethers.deployContract("TippingSystem"); // same sender and nonce: same address
      const contract = await tipping.getAddress();
      const deadline = (await chain.networkHelpers.time.latest()) + DAY;
      await tipping.connect(alice).sendTipByLink(oneTimeKey, deadline, "", "", { value: ETHER });
      const signature = await signClaim(oneTimeKey, { chainId, contract, tipId: 1, receiver: carol.address });
      return { chain, tipping, contract, carol, signature };
    };
    const here = await setUp(1);
    const there = await setUp(777);
    expect(there.contract).to.equal(here.contract);

    await here.tipping.claimTip(1, here.carol, here.signature);
    await expect(there.tipping.claimTip(1, there.carol, here.signature)).to.be.revertedWithCustomError(
      there.tipping,
      "WrongSignature",
    );
    await there.tipping.claimTip(1, there.carol, there.signature); // the signature for this chain works

    await here.chain.close();
    await there.chain.close();
  });

  it("not in its mirrored form (every ECDSA signature has a twin with another s)", async () => {
    const { tipping, carol, oneTimeKey, claim } = await loadFixture(withOpenTip);
    const { r, s, yParity } = ethers.Signature.from(await signClaim(oneTimeKey, claim));
    const curveOrder = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const mirrored = ethers.concat([r, ethers.toBeHex(curveOrder - BigInt(s), 32), yParity === 0 ? "0x1c" : "0x1b"]);

    await expect(tipping.claimTip(1, carol, mirrored)).to.be.revertedWithCustomError(tipping, "ECDSAInvalidSignatureS");
  });
});
