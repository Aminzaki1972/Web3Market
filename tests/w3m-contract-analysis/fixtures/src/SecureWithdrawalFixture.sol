// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

// Intentionally safe reference fixture for analyzer false-positive checks.
// Uses checks-effects-interactions and checks the external-call result.
// Test-only code; not a deployed Web3Market contract.
contract SecureWithdrawalFixture {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external {
        uint256 balance = balances[msg.sender];
        require(balance >= amount, "insufficient balance");

        // Effects before interaction: reentrant calls see the reduced balance.
        balances[msg.sender] = balance - amount;

        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "transfer failed");
    }
}
