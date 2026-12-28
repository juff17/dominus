### Improved
- **Reviews catch code that lies to the type checker.** They flag casts to `any`, `@ts-ignore`, `x!`, impossible mixes of optional fields and types written twice, each with what to do instead.

### Internal
- **The check fails on a new `any`, `@ts-ignore` or `x!`.** `@ts-expect-error` needs a reason, tests may use `x!`, and the 29 uses in source today can only go down.
