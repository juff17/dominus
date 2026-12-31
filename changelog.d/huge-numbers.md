### Fixed
- **Links with impossibly long numbers are refused.** A PR or pipeline link whose number is too big to read exactly opened the wrong one or none. Now Dominus says it isn't a link it can use.
- **An approval with a broken time is still read.** Dominus drops a saved time too big to be one, and shows the rest.
