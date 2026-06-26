/*
 * regex.test.js — dependency-free test suite for regex.js.
 * Run with:  node regex.test.js
 * Exits non-zero if any assertion fails.
 */
var RE = require("./regex.js");

var passed = 0;
var failed = 0;

function ok(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error("  ✗ FAIL: " + msg); }
}

function eq(actual, expected, msg) {
  var a = JSON.stringify(actual);
  var e = JSON.stringify(expected);
  ok(a === e, msg + "  (expected " + e + ", got " + a + ")");
}

function matches(pattern, str, flags) {
  return RE.compile(pattern, flags).test(str);
}

// ── Literals & concatenation ───────────────────────────────────────────────
ok(matches("abc", "abc"), "literal abc matches abc");
ok(matches("abc", "xxabcxx"), "literal abc found inside string");
ok(!matches("abc", "abx"), "abc does not match abx");
ok(matches("", ""), "empty pattern matches empty string");
ok(matches("", "anything"), "empty pattern matches anywhere");

// ── Dot (any char except newline) ───────────────────────────────────────────
ok(matches("a.c", "abc"), ". matches a single char");
ok(matches("a.c", "a c"), ". matches space");
ok(!matches("a.c", "ac"), ". requires exactly one char");
ok(!matches("a.c", "a\nc"), ". does not match newline");

// ── Alternation ─────────────────────────────────────────────────────────────
ok(matches("cat|dog", "dog"), "alternation right branch");
ok(matches("cat|dog", "cat"), "alternation left branch");
ok(!matches("cat|dog", "cow"), "alternation no match");
ok(matches("gr(a|e)y", "grey"), "grouped alternation grey");
ok(matches("gr(a|e)y", "gray"), "grouped alternation gray");

// ── Star / plus / optional ──────────────────────────────────────────────────
ok(matches("ab*c", "ac"), "star allows zero");
ok(matches("ab*c", "abbbbc"), "star allows many");
ok(!matches("ab+c", "ac"), "plus requires one");
ok(matches("ab+c", "abc"), "plus allows one");
ok(matches("ab+c", "abbbc"), "plus allows many");
ok(matches("colou?r", "color"), "optional absent");
ok(matches("colou?r", "colour"), "optional present");

// ── Bounded repetition {m,n} ────────────────────────────────────────────────
ok(matches("a{3}", "aaa"), "{3} exact matches aaa");
ok(!matches("^a{3}$", "aa"), "{3} rejects aa (anchored)");
ok(matches("a{2,4}", "aaa"), "{2,4} matches 3");
ok(matches("^a{2,}$", "aaaaaa"), "{2,} matches many anchored");
ok(!matches("^a{2,}$", "a"), "{2,} rejects single anchored");
ok(matches("^(ab){2,3}$", "ababab"), "{2,3} on a group");
ok(!matches("^(ab){2,3}$", "ab"), "{2,3} on a group rejects one rep");

// ── Character classes ───────────────────────────────────────────────────────
ok(matches("[abc]", "b"), "class membership");
ok(!matches("^[abc]$", "d"), "class non-membership");
ok(matches("[a-z]", "q"), "range a-z");
ok(matches("[A-Za-z0-9]", "M"), "multi-range");
ok(matches("^[^0-9]$", "x"), "negated class matches non-digit");
ok(!matches("^[^0-9]$", "5"), "negated class rejects digit");
ok(matches("[.]", "."), "dot inside class is literal");

// ── Shorthand classes ───────────────────────────────────────────────────────
ok(matches("\\d\\d\\d", "abc123"), "\\d\\d\\d finds 123");
ok(!matches("^\\d+$", "12a3"), "\\d+ anchored rejects letters");
ok(matches("^\\w+$", "hello_World99"), "\\w+ matches word chars");
ok(!matches("^\\w+$", "no space"), "\\w+ rejects space");
ok(matches("a\\sb", "a b"), "\\s matches space");
ok(matches("a\\sb", "a\tb"), "\\s matches tab");

// ── Escapes ─────────────────────────────────────────────────────────────────
ok(matches("3\\.14", "3.14"), "escaped dot literal matches");
ok(!matches("^3\\.14$", "3x14"), "escaped dot rejects other char");
ok(matches("a\\+b", "a+b"), "escaped plus literal");
ok(matches("\\(\\)", "()"), "escaped parens literal");

// ── Anchors ─────────────────────────────────────────────────────────────────
ok(matches("^abc", "abcdef"), "^ anchors at start");
ok(!matches("^abc", "xabc"), "^ rejects when not at start");
ok(matches("abc$", "xxabc"), "$ anchors at end");
ok(!matches("abc$", "abcx"), "$ rejects when not at end");
ok(matches("^\\d{4}-\\d{2}-\\d{2}$", "2026-06-26"), "ISO date pattern matches");
ok(!matches("^\\d{4}-\\d{2}-\\d{2}$", "2026/06/26"), "ISO date rejects slashes");

// ── Greedy longest-match semantics ──────────────────────────────────────────
eq(RE.compile("a+").search("baaab"), { index: 1, end: 4, match: "aaa" }, "a+ is greedy/longest");
eq(RE.compile("a.*b").search("axxbxxb"), { index: 0, end: 7, match: "axxbxxb" }, ".* greedy to last b");

// ── search() / findAll() ────────────────────────────────────────────────────
eq(RE.compile("\\d+").search("ab12cd345"), { index: 2, end: 4, match: "12" }, "search returns first match");
eq(RE.compile("\\d+").findAll("ab12cd345").map(function (m) { return m.match; }),
   ["12", "345"], "findAll returns all numeric runs");
eq(RE.compile("[a-z]+").findAll("Hi There 99 World").map(function (m) { return m.match; }),
   ["i", "here", "orld"], "findAll lowercase runs");

// ── Case-insensitive flag ───────────────────────────────────────────────────
ok(matches("hello", "HELLO", "i"), "i flag matches uppercase");
ok(matches("^[a-z]+$", "MixedCase", "i"), "i flag with class");
ok(!matches("hello", "HELLO"), "without i flag, case matters");

// ── Linear-time / no catastrophic backtracking ──────────────────────────────
// The classic evil pattern (a+)+$ against a long non-matching string makes a
// backtracking engine hang. The NFA simulation returns essentially instantly.
(function () {
  var evil = RE.compile("(a+)+$");
  var input = new Array(40).join("a") + "!"; // 39 a's then a '!'
  var t0 = Date.now();
  var res = evil.test(input);
  var dt = Date.now() - t0;
  ok(res === false, "evil pattern correctly does not match");
  ok(dt < 200, "evil pattern resolves fast (no catastrophic backtracking), took " + dt + "ms");
})();

// ── Error handling ──────────────────────────────────────────────────────────
function throws(fn) { try { fn(); return false; } catch (e) { return true; } }
ok(throws(function () { RE.compile("a("); }), "unbalanced ( throws");
ok(throws(function () { RE.compile("a)"); }), "unbalanced ) throws");
ok(throws(function () { RE.compile("*abc"); }), "leading quantifier throws");
ok(throws(function () { RE.compile("[a-z"); }), "unterminated class throws");

// ── Summary ─────────────────────────────────────────────────────────────────
console.log("\n" + passed + " passed, " + failed + " failed (" + (passed + failed) + " assertions)");
process.exit(failed === 0 ? 0 : 1);
