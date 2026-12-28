// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {CashBox} from "../CashBox.sol";

/// @dev The statement for `npm run prove`. Here anybody may use the cash box with any amount and any receiver, as
/// often as they like, in any order, and also from inside a payment. The compiler proves that the `assert` never fails.
contract CashBoxProof is CashBox {
    function takeIn() external payable {
        _takeIn();
    }

    function pay(address to, uint256 amount) external {
        _pay(to, amount);
    }

    function balanceCoversAllDebts() external view {
        assert(address(this).balance >= totalOwed());
    }
}
