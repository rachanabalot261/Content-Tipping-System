# Content Tipping System

A small Ethereum smart contract for tips in Ether: creators collect their tips themselves, and creators who have no wallet yet get a claim link.

```mermaid
flowchart LR
    T([Tipper])
    C([Creator])
    subgraph S [TippingSystem]
        CR["credit of the creator"]
        OT["open tip, locked under the<br/>address of a one-time key"]
    end
    T -- "sendTip" --> CR
    CR -- "withdraw" --> C
    T -- "sendTipByLink" --> OT
    OT -- "claimTip, signed with<br/>the one-time key" --> C
    OT -- "refundTip, after<br/>the deadline" --> T
    T -. "private key of the one-time key,<br/>by chat or mail: the claim link" .-> C
```

[![tests](https://github.com/rachanabalot261/Content-Tipping-System/actions/workflows/tests.yml/badge.svg)](https://github.com/rachanabalot261/Content-Tipping-System/actions/workflows/tests.yml)

**Nobody has audited this contract. Don't put real money into it.** This version is not deployed on any network.

## What it does

- **Tip an address.** The contract keeps the tip, and the creator takes it out with `withdraw`.
- **Tip somebody without a wallet.** The tipper makes a one-time key pair and sends the private key to the creator, for example inside a link. With this key the creator signs where the money shall go. Anybody can bring the signed claim to the chain, so the creator needs no Ether for gas.
- **Get it back.** If nobody claims the tip before its deadline (at most one year), the tipper takes the money back.
- **Nobody is in charge.** There is no owner, no fee, no pause and no upgrade, so nobody can take or freeze the money. The price: nobody can repair a bug or rescue lost money either.

## Run it

You need Node.js 22.13 or newer (tested with Node 26 on Linux). Nothing here needs a key or an account, and after `npm ci` the tests and the demo work without internet.

```bash
git clone https://github.com/rachanabalot261/Content-Tipping-System.git
cd Content-Tipping-System
npm ci
npm test
npm run demo
```

The compiler prints a few warnings: about a variable name in OpenZeppelin's code, and that the `transfer` of the first version is deprecated.

`npm run demo` plays the whole story on a private chain inside the process:

```text
1. A tip to an address
   Alice tips Bob 0.05 ETH. The contract keeps 0.05 ETH for Bob.
   Bob withdraws. Now the contract keeps 0 ETH for Bob.

2. A tip to Carol, who has no wallet yet
   Alice makes a one-time key and tips its address 0.2 ETH. This is tip number 2.
   Alice sends the private key to Carol, for example in a chat message.
   Carol makes a wallet. It has 0 ETH, so Carol can't pay for a transaction.
   Carol signs with the one-time key: "tip 2 goes to my new wallet". Dave sends this claim for Carol.

3. A thief reads the claim while it waits to be executed
   Mallory copies the signature, puts in another receiver and pays a higher fee to be first.
   Place 1 in the block: Mallory's copy, refused (WrongSignature).
   Place 2 in the block: Carol's claim, worked.
   Carol's wallet has 0.2 ETH.

4. A tip that nobody claims
   Alice tips 0.1 ETH by link again, but this link gets lost.
   Alice wants the money back at once: refused (ClaimPeriodNotOver).
   Eight days later Alice gets 0.1 ETH back.

At the end the contract owes 0 ETH and holds 0 ETH.
```

## How it works

| File | Content |
|---|---|
| `contracts/CashBox.sol` | the only code that moves Ether, and the sum of all money that the contract owes |
| `contracts/TippingSystem.sol` | who can get how much, when, and with which signature |
| `lib/claimLink.js` | the part outside of the chain: make a one-time key, sign a claim |
| `contracts/test/` | only for the tests: attackers, and the first version of this project |
| `test/`, `scripts/` | tests (ordinary use, attacks, random sequences), and the commands below |

**Why creators withdraw.** The first version paid the creator inside `sendTip`, with `transfer`. That hands only 2300 gas to the receiver, too little for many contract wallets, so nobody could tip them. Now every creator collects alone, and a receiver that refuses Ether blocks only itself. Every function that pays keeps the same order: check, change the books, pay.

**Why the link is a key and not a secret word.** A contract could store the hash of a secret and pay whoever shows the secret. But everybody can read a transaction before it is executed, so a thief could copy the secret, put in another receiver and pay a higher fee to be first. Here the one-time key signs the receiver, together with chain id, contract and tip number (EIP-712), and a copied claim still pays the right person.

**Why a tip leaves only a number in storage.** The first version stored every tip with all its texts, and a list of tips for each creator. No contract needs that. The event log is enough to show a creator all tips, and it is much cheaper:

| Gas for | old version | new version | |
|---|---:|---:|---:|
| first tip to a creator | 293,077 | 61,132 | 79 % less |
| each further tip to the same creator | 275,977 | 44,032 | 84 % less |
| 1 tip and its withdrawal | 293,077 | 97,245 | 67 % less |
| 10 tips to one creator and one withdrawal | 2,776,870 | 493,533 | 82 % less |

New: withdrawal 36,113, tip by link 106,170, claim 48,140,
refund 41,645.

(`npm run gas`, the same compiler settings for both versions, 44 and 23 characters of text.)

## Attacks, and what stops them

| Attack | What stops it | Test in `test/attacks.test.js` |
|---|---|---|
| Call back during a payment (re-entrancy) | the books change before the payment | "... from inside the payment of ...", for all 9 pairs of functions |
| Refuse Ether to block others | everybody withdraws alone | "a wallet that refuses all Ether blocks only itself ..." |
| See a waiting claim and redirect it (front-running) | the receiver is signed | "a claim that was seen can't be redirected ..."; the test before it shows that the theft works against a plain secret |
| Use a claim again for another tip, contract or chain (replay) | tip number, contract and chain id are signed, and a paid tip is deleted | "use a claim again (replay)", 4 tests |
| Claim too late, refund too early, or both | in each second only one of the two is allowed | "Claim" and "Refund" in `test/TippingSystem.test.js` |
| Force Ether into the contract | the books never look at the balance | "the forced Ether belongs to nobody ..." |
| Flood a creator with tiny tips | one number per creator, no list and no loop | "a flood of tiny tips ..." |

## Tests and results

- `npm test`: 56 tests. The random test sends 4000 actions of five people, right and wrong ones, and one of the five is a thief whose wallet makes each call a second time while it is being paid. A small model in JavaScript predicts each result. After each action the contract must hold exactly the money that it owes, plus the Ether that was forced into it. At the end everybody takes out everything.
- `npm run mutants`: puts 33 mistakes into copies of the project, one at a time, such as a missing check, a wrong order or a signature without the chain id. The tests notice all 33.
- `npm run coverage`: the tests run through 100 % of the lines and statements of both contracts.
- `npm run prove`: the model checker of the Solidity compiler proves that the balance of `CashBox.sol` is never lower than `totalOwed`, for all amounts and receivers and any number of calls, also from inside a payment. It refutes three broken versions.
  This assumes that the compiler's model of Ethereum is right, that `TippingSystem` moves Ether only with the two functions of the cash box, and that each of its functions calls `_takeIn` at most once. It doesn't prove that `totalOwed` is the sum of all credits and open tips: that is only tested. For the whole contract the solver finds no answer.
- `npm run slither`: static analysis (needs Python 3). Slither has 4 remarks on the two contracts, and all are intended: three comparisons with the block time, which a deadline needs, and the low-level `call` that replaces `transfer`.

## Limits

- A claim link is like cash: whoever has it can take the tip. The tipper knows the key too, and can take the tip back at any time before the claim.
- Money for an address that nobody controls, or for a contract that can't call `withdraw`, is lost.
- Other contracts can't read the texts of a tip. Everybody else can: all tips and messages are public.
- Only Ether, no tokens. There is no web page and no deployment script.
- `npm audit` warns about one package in the tools (December 2026): Hardhat checks its config file with it. For the contract's own dependency, `npm audit --omit=dev` finds nothing.

## Licence

MIT, see `LICENSE`. EIP-712 and the signature check come from [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts) (MIT).

The first version (autumn 2025) is still in the git history. This one was rebuilt in December 2026 with an AI assistant (Claude) as pair programmer.
