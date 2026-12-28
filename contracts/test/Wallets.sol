// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {CashBox} from "../CashBox.sol";

// Contract accounts for the tests: an honest one, a clumsy one and a thief.

/// @dev `execute` lets a test send any call from the account. Errors are passed on.
abstract contract ContractWallet {
    function execute(address target, bytes calldata data) external payable {
        Address.functionCallWithValue(target, data, msg.value);
    }
}

/// @dev An honest wallet that counts its payments. Writing the counter costs more than the 2300 gas of `transfer`.
contract CountingWallet is ContractWallet {
    uint256 public payments;

    receive() external payable {
        payments++;
    }
}

/// @dev A wallet that refuses all Ether, because its author forgot the `receive` function.
contract RejectingWallet is ContractWallet {}

/// @dev A thief: while it is being paid, it calls the paying contract a second time, before the first call has ended.
contract ReentrantWallet is ContractWallet {
    bytes private _secondCall;
    uint256 public attempts;
    bool public secondCallWorked;
    bool public sawWrongBooks;

    function attack(address target, bytes calldata firstCall, bytes calldata secondCall) external payable {
        _secondCall = secondCall;
        Address.functionCallWithValue(target, firstCall, msg.value);
        delete _secondCall;
    }

    receive() external payable {
        // A look at the books in the middle of the payment: do they already know that the money is gone?
        if (msg.sender.balance < CashBox(msg.sender).totalOwed()) sawWrongBooks = true;

        bytes memory secondCall = _secondCall;
        if (secondCall.length > 0) {
            delete _secondCall; // only one second call, or the thief would run out of gas
            attempts++;
            (bool worked, ) = msg.sender.call(secondCall);
            if (worked) secondCallWorked = true;
        }
    }
}
