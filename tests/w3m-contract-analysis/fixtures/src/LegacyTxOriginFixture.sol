// SPDX-License-Identifier: MIT
pragma solidity ^0.6.0;

// INTENTIONALLY VULNERABLE LEGACY FIXTURE.
// Never deploy this contract. It verifies per-file compiler selection.
contract LegacyTxOriginFixture {
    address public owner;

    constructor() public {
        owner = msg.sender;
    }

    function sweep(address payable recipient) external {
        require(tx.origin == owner, "not owner");
        recipient.transfer(address(this).balance);
    }
}
