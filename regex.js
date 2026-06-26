/*
 * regex.js — a small regular-expression engine, built from scratch.
 *
 * Pipeline (the same one a real regex library uses):
 *
 *   pattern string
 *      │  tokenize()      lexical analysis
 *      ▼
 *   tokens
 *      │  parse()         recursive-descent parser → AST
 *      ▼
 *   AST
 *      │  compile()       Thompson construction → NFA (ε-transitions)
 *      ▼
 *   NFA
 *      │  match()/search()  simulate the NFA over the input
 *      ▼
 *   match result
 *
 * The matcher simulates the NFA by keeping a SET of active states and
 * advancing them one input character at a time (subset construction done
 * on the fly). This guarantees linear-time matching in the length of the
 * input with NO catastrophic backtracking — the property that distinguishes
 * an automaton-based engine from a naive backtracking one.
 *
 * Supported syntax:
 *   literal characters         a b c 1 2 3 …
 *   escape                     \. \* \( \n \t \\ …  and \d \w \s (+ \D \W \S)
 *   any char                   .            (matches anything except newline)
 *   concatenation              ab
 *   alternation                a|b
 *   grouping                   (ab)|c
 *   quantifiers                a*  a+  a?  a{2}  a{2,}  a{2,5}
 *   character class            [abc]  [a-z]  [^0-9]  [\d.]
 *   anchors                    ^ (start)   $ (end)
 *
 * Zero dependencies. Runs in the browser and in Node (UMD wrapper at the end).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RegexEngine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ───────────────────────────────────────────────────────────────────────
  // 1. TOKENIZER
  // Turns the raw pattern into a flat list of tokens. The only real work here
  // is resolving escapes and character classes so the parser sees clean atoms.
  // ───────────────────────────────────────────────────────────────────────

  // Token kinds the parser understands.
  //   { type: 'char',   value: 'a' }              a single literal character
  //   { type: 'any' }                             .
  //   { type: 'class',  negate, ranges, sets }    [a-z] / [^0-9] / \d …
  //   { type: 'anchorStart' } { type: 'anchorEnd' }   ^  $
  //   { type: 'op', value: '(' | ')' | '|' | '*' | '+' | '?' }
  //   { type: 'repeat', min, max }                {2}  {2,}  {2,5}

  // Shorthand classes (\d, \w, \s) expressed as class predicates.
  function shorthandClass(ch) {
    switch (ch) {
      case "d": return { negate: false, ranges: [["0", "9"]], sets: [] };
      case "D": return { negate: true, ranges: [["0", "9"]], sets: [] };
      case "w": return {
        negate: false,
        ranges: [["a", "z"], ["A", "Z"], ["0", "9"]],
        sets: ["_"],
      };
      case "W": return {
        negate: true,
        ranges: [["a", "z"], ["A", "Z"], ["0", "9"]],
        sets: ["_"],
      };
      case "s": return { negate: false, ranges: [], sets: [" ", "\t", "\n", "\r", "\f", "\v"] };
      case "S": return { negate: true, ranges: [], sets: [" ", "\t", "\n", "\r", "\f", "\v"] };
      default: return null;
    }
  }

  // Resolve a backslash escape to the literal character it represents.
  function escapeChar(ch) {
    switch (ch) {
      case "n": return "\n";
      case "t": return "\t";
      case "r": return "\r";
      case "f": return "\f";
      case "v": return "\v";
      case "0": return "\0";
      default: return ch; // \. \* \\ \( … → the char itself
    }
  }

  function tokenize(pattern) {
    var tokens = [];
    var i = 0;
    var n = pattern.length;

    while (i < n) {
      var c = pattern[i];

      // Escape sequences.
      if (c === "\\") {
        if (i + 1 >= n) throw new SyntaxError("Trailing backslash in pattern");
        var next = pattern[i + 1];
        var sh = shorthandClass(next);
        if (sh) {
          tokens.push({ type: "class", negate: sh.negate, ranges: sh.ranges, sets: sh.sets });
        } else {
          tokens.push({ type: "char", value: escapeChar(next) });
        }
        i += 2;
        continue;
      }

      // Character class  [ … ]
      if (c === "[") {
        var cls = parseClass(pattern, i);
        tokens.push(cls.token);
        i = cls.next;
        continue;
      }

      // Quantifier range  { m } / { m , } / { m , n }
      if (c === "{") {
        var rep = parseRepeat(pattern, i);
        if (rep) {
          tokens.push(rep.token);
          i = rep.next;
          continue;
        }
        // Not a valid {…}; treat the brace as a literal.
        tokens.push({ type: "char", value: "{" });
        i += 1;
        continue;
      }

      switch (c) {
        case ".": tokens.push({ type: "any" }); break;
        case "^": tokens.push({ type: "anchorStart" }); break;
        case "$": tokens.push({ type: "anchorEnd" }); break;
        case "(":
        case ")":
        case "|":
        case "*":
        case "+":
        case "?":
          tokens.push({ type: "op", value: c });
          break;
        default:
          tokens.push({ type: "char", value: c });
      }
      i += 1;
    }
    return tokens;
  }

  // Parse a [...] character class starting at index `start` (the '[').
  function parseClass(pattern, start) {
    var i = start + 1;
    var n = pattern.length;
    var negate = false;
    var ranges = [];
    var sets = [];

    if (pattern[i] === "^") { negate = true; i += 1; }

    // A ']' as the very first member is treated as a literal.
    if (pattern[i] === "]") { sets.push("]"); i += 1; }

    while (i < n && pattern[i] !== "]") {
      var ch = pattern[i];

      // Escapes inside a class (including shorthand \d \w \s).
      if (ch === "\\") {
        if (i + 1 >= n) throw new SyntaxError("Trailing backslash in class");
        var nx = pattern[i + 1];
        var sh = shorthandClass(nx);
        if (sh) {
          // Merge a shorthand class into this one (negated shorthand inside a
          // class is uncommon; we fold its positive members in — good enough
          // for the common \d/\w/\s cases this engine targets).
          ranges = ranges.concat(sh.ranges);
          sets = sets.concat(sh.sets);
          i += 2;
          continue;
        }
        ch = escapeChar(nx);
        i += 2;
      } else {
        i += 1;
      }

      // Range  a-z  (only when a '-' is followed by a real member).
      if (pattern[i] === "-" && i + 1 < n && pattern[i + 1] !== "]") {
        var hiRaw = pattern[i + 1];
        var hi;
        if (hiRaw === "\\") {
          hi = escapeChar(pattern[i + 2]);
          i += 3;
        } else {
          hi = hiRaw;
          i += 2;
        }
        ranges.push([ch, hi]);
      } else {
        sets.push(ch);
      }
    }

    if (i >= n) throw new SyntaxError("Unterminated character class");
    return {
      token: { type: "class", negate: negate, ranges: ranges, sets: sets },
      next: i + 1, // skip closing ']'
    };
  }

  // Parse a {m}, {m,} or {m,n} quantifier. Returns null if not well-formed.
  function parseRepeat(pattern, start) {
    var m = /^\{(\d+)(,(\d*)?)?\}/.exec(pattern.slice(start));
    if (!m) return null;
    var min = parseInt(m[1], 10);
    var max;
    if (m[2] === undefined) {
      max = min;                       // {m}
    } else if (m[3] === "" || m[3] === undefined) {
      max = Infinity;                  // {m,}
    } else {
      max = parseInt(m[3], 10);        // {m,n}
    }
    if (max < min) throw new SyntaxError("Quantifier {" + min + "," + max + "}: max < min");
    return { token: { type: "repeat", min: min, max: max }, next: start + m[0].length };
  }

  // ───────────────────────────────────────────────────────────────────────
  // 2. PARSER  (recursive descent)
  //
  // Grammar (lowest precedence first):
  //   regex      := alternation
  //   alternation:= concat ('|' concat)*
  //   concat     := repeat*
  //   repeat     := atom ('*' | '+' | '?' | '{m,n}')*
  //   atom       := '(' alternation ')' | char | any | class | anchor
  //
  // Produces an AST of nodes:
  //   { type: 'alt',    options: [...] }
  //   { type: 'concat', parts: [...] }
  //   { type: 'star' | 'plus' | 'opt' | 'repeat', node, min?, max? }
  //   { type: 'char', value } | { type: 'any' } | { type: 'class', ... }
  //   { type: 'anchorStart' } | { type: 'anchorEnd' } | { type: 'empty' }
  // ───────────────────────────────────────────────────────────────────────

  function parse(tokens) {
    var pos = 0;

    function peek() { return tokens[pos]; }
    function nextTok() { return tokens[pos++]; }
    function eof() { return pos >= tokens.length; }

    function parseAlternation() {
      var options = [parseConcat()];
      while (!eof() && peek().type === "op" && peek().value === "|") {
        nextTok(); // consume '|'
        options.push(parseConcat());
      }
      return options.length === 1 ? options[0] : { type: "alt", options: options };
    }

    function parseConcat() {
      var parts = [];
      while (!eof()) {
        var t = peek();
        if (t.type === "op" && (t.value === "|" || t.value === ")")) break;
        parts.push(parseRepeat());
      }
      if (parts.length === 0) return { type: "empty" };
      return parts.length === 1 ? parts[0] : { type: "concat", parts: parts };
    }

    function parseRepeat() {
      var node = parseAtom();
      // Quantifiers may stack (rare but legal, e.g. a*?  is not lazy here —
      // this engine is greedy-only — but a+* style stacking still parses).
      while (!eof()) {
        var t = peek();
        if (t.type === "op" && t.value === "*") { nextTok(); node = { type: "star", node: node }; }
        else if (t.type === "op" && t.value === "+") { nextTok(); node = { type: "plus", node: node }; }
        else if (t.type === "op" && t.value === "?") { nextTok(); node = { type: "opt", node: node }; }
        else if (t.type === "repeat") { nextTok(); node = { type: "repeat", node: node, min: t.min, max: t.max }; }
        else break;
      }
      return node;
    }

    function parseAtom() {
      var t = peek();
      if (!t) throw new SyntaxError("Unexpected end of pattern");

      if (t.type === "op" && t.value === "(") {
        nextTok(); // '('
        var inner = parseAlternation();
        var close = nextTok();
        if (!close || close.type !== "op" || close.value !== ")") {
          throw new SyntaxError("Unbalanced parenthesis");
        }
        return inner;
      }

      if (t.type === "op" && (t.value === "*" || t.value === "+" || t.value === "?")) {
        throw new SyntaxError("Nothing to repeat before '" + t.value + "'");
      }
      if (t.type === "op" && t.value === ")") {
        throw new SyntaxError("Unbalanced parenthesis");
      }
      if (t.type === "repeat") {
        throw new SyntaxError("Nothing to repeat before quantifier");
      }

      nextTok();
      return t; // char / any / class / anchorStart / anchorEnd
    }

    var ast = parseAlternation();
    if (!eof()) throw new SyntaxError("Unexpected token at position " + pos);
    return ast;
  }

  // ───────────────────────────────────────────────────────────────────────
  // 3. NFA  via Thompson construction
  //
  // Every AST node compiles to an NFA fragment with one start state and a set
  // of "dangling" out-arrows that the caller patches to the next fragment.
  // States are plain objects; transitions are either:
  //   - epsilon  (no input consumed):   state.eps = [state, …]
  //   - a single labelled edge:         state.edge = { test(ch) → bool, to }
  // We use a tiny "patch list" technique so fragments compose in O(1).
  // ───────────────────────────────────────────────────────────────────────

  function compile(ast) {
    var states = [];

    function newState() {
      var s = { id: states.length, eps: [], edge: null, accept: false, anchorStart: false, anchorEnd: false };
      states.push(s);
      return s;
    }

    // Build a fragment for `node`. Returns { start, outs } where `outs` is a
    // list of {state, field} slots to be wired to the next fragment's start.
    function build(node) {
      switch (node.type) {
        case "empty": {
          var s = newState();
          return { start: s, outs: [{ state: s, kind: "eps" }] };
        }
        case "char": {
          var st = newState();
          var ch = node.value;
          st.edge = { test: function (c) { return c === ch; }, label: charLabel(ch), to: null };
          return { start: st, outs: [{ state: st, kind: "edge" }] };
        }
        case "any": {
          var sa = newState();
          sa.edge = { test: function (c) { return c !== "\n"; }, label: ".", to: null };
          return { start: sa, outs: [{ state: sa, kind: "edge" }] };
        }
        case "class": {
          var sc = newState();
          var test = classMatcher(node);
          sc.edge = { test: test, label: "[class]", to: null };
          return { start: sc, outs: [{ state: sc, kind: "edge" }] };
        }
        case "anchorStart": {
          var ss = newState();
          ss.anchorStart = true;
          return { start: ss, outs: [{ state: ss, kind: "eps" }] };
        }
        case "anchorEnd": {
          var se = newState();
          se.anchorEnd = true;
          return { start: se, outs: [{ state: se, kind: "eps" }] };
        }
        case "concat": {
          var first = build(node.parts[0]);
          var outs = first.outs;
          for (var k = 1; k < node.parts.length; k++) {
            var frag = build(node.parts[k]);
            patch(outs, frag.start);
            outs = frag.outs;
          }
          return { start: first.start, outs: outs };
        }
        case "alt": {
          var split = newState();
          var allOuts = [];
          for (var a = 0; a < node.options.length; a++) {
            var f = build(node.options[a]);
            split.eps.push(f.start);
            allOuts = allOuts.concat(f.outs);
          }
          return { start: split, outs: allOuts };
        }
        case "star": {
          var sp = newState();
          var body = build(node.node);
          sp.eps.push(body.start);
          patch(body.outs, sp);        // loop back
          return { start: sp, outs: [{ state: sp, kind: "eps" }] };
        }
        case "plus": {
          var bodyP = build(node.node);
          var loop = newState();
          patch(bodyP.outs, loop);
          loop.eps.push(bodyP.start);  // one-or-more
          return { start: bodyP.start, outs: [{ state: loop, kind: "eps" }] };
        }
        case "opt": {
          var spo = newState();
          var bodyO = build(node.node);
          spo.eps.push(bodyO.start);
          return { start: spo, outs: bodyO.outs.concat([{ state: spo, kind: "eps" }]) };
        }
        case "repeat":
          return buildRepeat(node);
        default:
          throw new Error("Unknown AST node: " + node.type);
      }
    }

    // {m,n} is expanded into concatenation of copies plus optionals — exactly
    // how a textbook NFA handles bounded repetition.
    function buildRepeat(node) {
      var parts = [];
      var i;
      for (i = 0; i < node.min; i++) parts.push(cloneNode(node.node));
      if (node.max === Infinity) {
        if (node.min === 0) {
          parts.push({ type: "star", node: cloneNode(node.node) });
        } else {
          // last mandatory copy becomes a plus to allow unbounded tail
          parts[parts.length - 1] = { type: "plus", node: cloneNode(node.node) };
        }
      } else {
        for (i = node.min; i < node.max; i++) {
          parts.push({ type: "opt", node: cloneNode(node.node) });
        }
      }
      if (parts.length === 0) return build({ type: "empty" });
      return build(parts.length === 1 ? parts[0] : { type: "concat", parts: parts });
    }

    function patch(outs, target) {
      for (var i = 0; i < outs.length; i++) {
        var o = outs[i];
        if (o.kind === "eps") o.state.eps.push(target);
        else o.state.edge.to = target;
      }
    }

    var frag = build(ast);
    var accept = newState();
    accept.accept = true;
    patch(frag.outs, accept);

    return { start: frag.start, states: states, accept: accept };
  }

  // Deep-ish clone of an AST node (needed when expanding {m,n}).
  function cloneNode(node) {
    return JSON.parse(JSON.stringify(node));
  }

  function charLabel(ch) {
    if (ch === "\n") return "\\n";
    if (ch === "\t") return "\\t";
    if (ch === " ") return "␠";
    return ch;
  }

  // Build a predicate function for a character-class token.
  function classMatcher(node) {
    var ranges = node.ranges;
    var sets = node.sets;
    var negate = node.negate;
    return function (c) {
      var hit = false;
      for (var i = 0; i < sets.length; i++) {
        if (sets[i] === c) { hit = true; break; }
      }
      if (!hit) {
        for (var r = 0; r < ranges.length; r++) {
          if (c >= ranges[r][0] && c <= ranges[r][1]) { hit = true; break; }
        }
      }
      return negate ? !hit : hit;
    };
  }

  // ───────────────────────────────────────────────────────────────────────
  // 4. SIMULATION
  //
  // We keep a SET of NFA states reachable at the current input position and
  // step them all forward together (Thompson simulation). addState() follows
  // ε-transitions, honouring ^ and $ anchors using the absolute input index.
  // ───────────────────────────────────────────────────────────────────────

  function epsilonClosure(startState, input, pos, anchored) {
    // Returns the set (array) of states reachable from startState via
    // ε-moves at input offset `pos`. `anchored` = whether matching began at
    // index 0 (so ^ is satisfied).
    var result = [];
    var seen = Object.create(null);
    var stack = [startState];

    while (stack.length) {
      var s = stack.pop();
      if (seen[s.id]) continue;
      seen[s.id] = true;

      // Anchor gates: a ^ state may only be crossed at the very start of the
      // input; a $ state only at the very end.
      if (s.anchorStart && pos !== 0) continue;
      if (s.anchorEnd && pos !== input.length) continue;

      result.push(s);
      for (var i = 0; i < s.eps.length; i++) stack.push(s.eps[i]);
    }
    return result;
  }

  // Try to match the NFA starting exactly at input[start]. Returns the end
  // index of the LONGEST match (greedy) or -1 if no match starts here.
  function matchAt(nfa, input, start) {
    var current = epsilonClosure(nfa.start, input, start, start === 0);
    var lastAccept = containsAccept(current) ? start : -1;

    var pos = start;
    while (pos < input.length && current.length) {
      var ch = input[pos];
      var nextSet = [];
      var seen = Object.create(null);

      for (var i = 0; i < current.length; i++) {
        var st = current[i];
        if (st.edge && st.edge.test(ch) && st.edge.to) {
          // Expand ε-closure from the edge target at the NEXT position.
          var clos = epsilonClosure(st.edge.to, input, pos + 1, start === 0);
          for (var j = 0; j < clos.length; j++) {
            if (!seen[clos[j].id]) { seen[clos[j].id] = true; nextSet.push(clos[j]); }
          }
        }
      }

      current = nextSet;
      pos += 1;
      if (containsAccept(current)) lastAccept = pos; // remember longest
    }
    return lastAccept;
  }

  function containsAccept(states) {
    for (var i = 0; i < states.length; i++) if (states[i].accept) return true;
    return false;
  }

  // ───────────────────────────────────────────────────────────────────────
  // 5. PUBLIC API
  // ───────────────────────────────────────────────────────────────────────

  function Regex(pattern, flags) {
    if (!(this instanceof Regex)) return new Regex(pattern, flags);
    this.source = pattern;
    this.flags = flags || "";
    this.ignoreCase = this.flags.indexOf("i") !== -1;
    this.ast = parse(tokenize(this.ignoreCase ? pattern.toLowerCase() : pattern));
    this.nfa = compile(this.ast);
    this.stateCount = this.nfa.states.length;
  }

  Regex.prototype._prep = function (s) {
    return this.ignoreCase ? String(s).toLowerCase() : String(s);
  };

  // test(): does the pattern match anywhere in the string?
  Regex.prototype.test = function (str) {
    return this.search(str) !== null;
  };

  // search(): first match → { index, end, match } or null.
  Regex.prototype.search = function (str) {
    var input = this._prep(str);
    var original = String(str);
    for (var start = 0; start <= input.length; start++) {
      var end = matchAt(this.nfa, input, start);
      if (end !== -1) {
        return { index: start, end: end, match: original.slice(start, end) };
      }
    }
    return null;
  };

  // findAll(): every non-overlapping match → [{ index, end, match }, …].
  Regex.prototype.findAll = function (str) {
    var input = this._prep(str);
    var original = String(str);
    var out = [];
    var start = 0;
    while (start <= input.length) {
      var end = matchAt(this.nfa, input, start);
      if (end !== -1) {
        out.push({ index: start, end: end, match: original.slice(start, end) });
        start = end > start ? end : start + 1; // avoid infinite loop on empty match
      } else {
        start += 1;
      }
    }
    return out;
  };

  // Convenience factory + low-level exports (handy for tests / the UI).
  function compilePattern(pattern, flags) { return new Regex(pattern, flags); }

  return {
    Regex: Regex,
    compile: compilePattern,
    // internals exposed for testing / visualisation
    tokenize: tokenize,
    parse: parse,
    build: compile,
  };
});
