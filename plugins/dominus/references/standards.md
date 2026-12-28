# Coding standards

Read this from `${CLAUDE_PLUGIN_ROOT}/references/standards.md`. Never copy it.

The repo comes first. Its CLAUDE.md, its linter and formatter config, and the
patterns it already uses win over anything here. These rules apply where the
repo has none, or where a change breaks the repo's own patterns. In a review,
each one is a [nit] unless it causes a bug.

| Rule | Flag when | Prefer |
| --- | --- | --- |
| Follow existing patterns | New code solves a solved problem differently, with its own logger, its own fetch wrapper or new naming | The existing helper or pattern, linked in the comment |
| Real enums, not strings | A closed set is passed or compared as bare strings, like `car === 'ferrari'` or `status: string` | `Car.Ferrari`, typed as `Car` |
| Tests that can fail | A test would still pass with the behavior broken: a loose assertion, or one of the five patterns in `${CLAUDE_PLUGIN_ROOT}/skills/check/references/tests.md`, ranked as that file says | An assertion on what a user of the code sees, that you have watched fail |
| Prompts in reusable blocks | The same sentences appear in two prompts, or one prompt mixes shared rules with its own | One block per shared rule, composed where it's used |
| MD or inline prompts | A very large system prompt is a string in code, or a short, frequent prompt is its own MD file | A large system prompt in an `.md` file, a small frequent one as an inline template with injected values |
| Tool schema has one source | A prompt re-lists a tool's params, types or allowed values | The schema describes the tool, and the prompt says when to use it |
| Options live in the schema | Allowed values or defaults are explained in prose, or checked by hand | `z.enum([...])`, `.describe()` and `.default()`, or pydantic's `Literal`, `Enum` and `Field(description=...)` |
| No lying to the type checker | A cast, a directive or a loose type hides a mistake the checker would have caught: one of the five patterns under "The type checker rule" | What that table says to do instead |

## The type checker rule

A type error should show up in the checks, not when the code runs. These five
patterns hide it. The examples are TypeScript, and the same holds in any typed
language, such as `Any`, `cast()` and `# type: ignore` in Python.

| Pattern | What goes wrong | Do instead | Fine when |
| --- | --- | --- | --- |
| `as any`, `as unknown as X` | Turns checking off for that value | Check the data where it enters | A library's types have a gap, which is rare |
| `@ts-ignore` | Hides this error and every later one | Fix it, or use `@ts-expect-error` with a reason | Rarely |
| `x!`, "trust me, it exists" | Crashes when it doesn't | Handle the missing case | Setup code and tests |
| Many optional fields for states | Allows impossible mixes, such as loading and failed at once | One type per state, with a `kind` field | The options really are independent |
| The same type written twice | The copies drift apart | Import it, or derive it from the schema | Two things only look alike today |

```ts
// Flag: loading and failed can both be set
type Load = { isLoading?: boolean; error?: string; orders?: Order[] }

// Prefer: one state at a time, and the compiler knows which fields it has
type Load =
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  | { kind: 'done'; orders: Order[] }
```

A linter usually catches the first three. The last two need a reader, so look
for them in every new or changed type.

## The enum rule

A closed set of values gets a name and a type. The compiler then catches
typos, and every use can be found by searching for the name.

```ts
// Flag
if (car === 'ferrari') { ... }
function price(car: string) { ... }

// Prefer
enum Car { Ferrari = 'ferrari', Porsche = 'porsche' }
if (car === Car.Ferrari) { ... }
function price(car: Car) { ... }
```

```python
class Car(StrEnum):
    FERRARI = "ferrari"
    PORSCHE = "porsche"

if car is Car.FERRARI: ...
```

- Where TypeScript forbids `enum` (`erasableSyntaxOnly`, as in dominus), use
  a const object. The call sites stay the same:
  `const Car = { Ferrari: 'ferrari' } as const` with
  `type Car = (typeof Car)[keyof typeof Car]`.
- A union type alone (`type Car = 'ferrari' | 'porsche'`) still means string
  literals at the call sites. Flag it only where the repo already uses enums.
- In tool schemas, build `z.enum` or `Literal` from the same enum, so there's
  one list.
- This is a default, not a hard rule. Skip it where an enum adds ceremony
  and catches nothing, as with a value used in one place, a throwaway script
  or test fixture, or a string that's really open, like user input or an
  external API's free-form field.

## Prompts and tool schemas

```ts
// Flag: the prompt repeats the schema, and the two drift apart
const prompt = `Call search with query (string, required) and limit (1-50, default 10).`

// Prefer: the schema says it once, and the prompt says when
const search = z.object({
  query: z.string().describe('Words to search for'),
  limit: z.number().int().min(1).max(50).default(10),
})
const prompt = `${SHARED.citeSources}\nSearch before answering questions about orders.`
```

- A sentence two prompts share is one block, imported by both.
- A prompt holds its own instructions. Values are injected into it, never
  pasted in by hand.
- In pydantic, use `Field(description=...)` and `Literal[...]` or an `Enum`,
  never "one of a, b, c" written in a prompt.
