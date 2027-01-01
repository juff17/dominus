### Improved
- **The check skill finds more missed states.** It looks for no answer read as "no", a dropped fact filled by a default, state lost in a restart, and two paths to one action with different rules.

### Internal
- **Checks that stop agents less.** A ratchet count that drops is lowered by the commit itself, test files may hold 1,500 lines, and an `await` in a loop is no longer counted.
- **No skipped cases.** A `switch` that misses a case of its type fails `npm run check`.
