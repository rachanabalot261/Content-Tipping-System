// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title Cash box
/// @notice The only code in this project that moves Ether. It also keeps the sum of all money that the contract owes.
/// The balance of the contract is never lower than this sum: `npm run prove` lets the compiler prove it.
abstract contract CashBox {
    /// @dev `private`: the compiler makes sure that nothing but the two functions below can change this number.
    uint256 private _totalOwed;

    error NoEtherSent();
    error InvalidReceiver(address receiver);
    error PaymentFailed(address to);

    /// @notice The sum of all money that the contract owes to somebody, in wei.
    function totalOwed() public view returns (uint256) {
        return _totalOwed;
    }

    /// @dev The only way in. A function may call it only once: `msg.value` stays the same, so a second call would book
    /// the same money again.
    function _takeIn() internal {
        require(msg.value > 0, NoEtherSent());
        _totalOwed += msg.value;
    }

    /// @dev The only way out. The caller must have crossed out the claim to this money before.
    ///
    /// `call` hands nearly all remaining gas to the receiver. The older `transfer` hands over only 2300 gas, which is
    /// too little for many contract wallets. The price is that the receiver can call back into this contract, so the
    /// books must be right before the payment. If the payment fails, the whole transaction is undone.
    function _pay(address to, uint256 amount) internal {
        require(to != address(0), InvalidReceiver(to));
        _totalOwed -= amount;
        (bool paid, ) = to.call{value: amount}("");
        require(paid, PaymentFailed(to));
    }
}
