### Fixed
- **Answers and messages to an agent no longer fail right after the last one.** Sending two in a row could be refused, because the hidden terminal of the first was still closing. Dominus now opens it again.
- **Approvals that an older PR monitor removed no longer stay in the list.** One removed the moment it was settled could stay there for good.
