# Regex Engine — built from scratch

> **Tool 10 of 30 — Building in public.**
> A working regular-expression engine implemented from first principles in plain
> JavaScript. It does **not** delegate to the native `RegExp`; it tokenizes the
> pattern, parses it into an AST, compiles that to a **non-deterministic finite
> automaton (NFA)** via Thompson's construction, and matches by simulating the
> automaton — so matching is **linear in the input length with no catastrophic
> backtracking**.

This is the technique behind real regex libraries (RE2, the Thompson/Pike
lineage). It's a deliberate step up in complexity from the earlier tools in this
series: where the diff tool (Day 9) was an algorithm on *sequences*, this is an
algorithm on *automata* — formal-language theory turned into running code.

---

## What it does

Type a pattern and a test string; every match is highlighted live in the
browser. The engine reports how many NFA states the pattern compiled to and how
long matching took.

### Supported syntax

| Feature | Example |
|---|---|
| Literals & concatenation | `abc` |
| Any character (not newline) | `a.c` |
| Alternation | `cat\|dog`, `gr(a\|e)y` |
| Grouping | `(ab)+` |
| Quantifiers | `a*` `a+` `a?` |
| Bounded repetition | `a{3}` `a{2,}` `a{2,5}` |
| Character classes | `[abc]` `[a-z]` `[^0-9]` |
| Shorthand classes | `\d \w \s` (and `\D \W \S`) |
| Escapes | `\.` `\(` `\\` `\n` `\t` |
| Anchors | `^` (start), `$` (end) |
| Case-insensitive flag | `i` |

Matching is **greedy** and returns the **longest** match starting at the
earliest position (standard POSIX-leftmost-longest-style semantics).

---

## How it works

```
pattern ──tokenize──▶ tokens ──parse──▶ AST ──compile──▶ NFA ──simulate──▶ match
```

1. **Tokenizer** — resolves escapes, `\d/\w/\s` shorthands and `[...]` classes
   into clean atoms.
2. **Recursive-descent parser** — a small precedence grammar
   (`alternation → concat → repeat → atom`) builds the AST and reports syntax
   errors (unbalanced parens, dangling quantifiers, unterminated classes).
3. **Thompson construction** — each AST node becomes a tiny NFA fragment with
   ε-transitions, composed in O(1) using a patch-list technique. `{m,n}` is
   expanded into concatenations of copies plus optionals.
4. **Simulation** — the matcher keeps a **set** of active states and advances
   them all together one character at a time (subset construction on the fly).
   Because the active set never exceeds the number of states, the infamous
   *evil* pattern `(a+)+$` against a long non-matching string resolves
   instantly instead of hanging — see the test suite.

---

## Usage

### In the browser

Open `index.html`. Everything runs client-side; no build step, no dependencies.

### In Node / as a module

```js
const RE = require("./regex.js");

const re = RE.compile("\\d{4}-\\d{2}-\\d{2}");
re.test("Released on 2026-06-26");                 // → true
re.search("Released on 2026-06-26");               // → { index: 12, end: 22, match: "2026-06-26" }
RE.compile("[a-z]+", "i").findAll("Hi There 99");  // → [{…"Hi"}, {…"There"}]
```

**API**

| Call | Returns |
|---|---|
| `RE.compile(pattern, flags?)` | a `Regex` instance (`flags` supports `i`) |
| `re.test(str)` | `boolean` — does it match anywhere? |
| `re.search(str)` | first match `{ index, end, match }` or `null` |
| `re.findAll(str)` | array of all non-overlapping matches |
| `re.stateCount` | number of states in the compiled NFA |

---

## Tests

```bash
node regex.test.js
```

A dependency-free suite — **65 assertions** covering literals, dot, alternation,
quantifiers, bounded repetition, classes, shorthands, escapes, anchors, greedy
longest-match, `search`/`findAll`, the case-insensitive flag, syntax-error
handling, and a **catastrophic-backtracking guard** proving the `(a+)+$` evil
pattern resolves in well under 200 ms. All passing.

---

## Files

| File | Purpose |
|---|---|
| `regex.js` | the engine — tokenizer, parser, NFA compiler, simulator (UMD: browser + Node) |
| `regex.test.js` | dependency-free Node test suite |
| `index.html` | interactive regex tester UI |

---

## Skills demonstrated

Formal-language theory (regular expressions ↔ finite automata), **Thompson NFA
construction**, recursive-descent parsing, tokenizer/lexer design, on-the-fly
subset construction, greedy longest-match semantics, avoidance of catastrophic
backtracking, XSS-safe DOM rendering, and a thorough hand-written test suite —
all with zero runtime dependencies.
