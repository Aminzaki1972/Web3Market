// SPDX-License-Identifier: MIT
pragma solidity ^0.6.0;

// INTENTIONALLY VULNERABLE LEGACY FIXTURE.
// Never deploy this contract. It verifies per-file compiler selection.
contract LegacyTxOriginFixture {
    address public owner;

    constructor() public {
        owner = msg.sender;
    }

    function isOwner() external view returns (bool) {
        return tx.origin == owner;
    }
}
