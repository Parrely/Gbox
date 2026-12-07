// What the Mac app's own inline Markdown reader makes of each input: Apple's AttributedString(markdown:) with
// .inlineOnlyPreservingWhitespace, which is what Markdown.inline is on the Mac (Markdown.swift). Made on a Mac by
// running each input through it and writing down the runs; rows-markdown.js must give the same.
// A run is { text } plus bold, italic, code, strike (true) and link (the address) where they apply.
export const CASES = [
 {
  "input": "Done. `greet` now takes a name, and **all 12 tests pass**.",
  "runs": [
   {
    "text": "Done. "
   },
   {
    "code": true,
    "text": "greet"
   },
   {
    "text": " now takes a name, and "
   },
   {
    "bold": true,
    "text": "all 12 tests pass"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "Built [the page](preview.html) with a chart saved as `chart.png`. It is also running at http://localhost:5173.",
  "runs": [
   {
    "text": "Built "
   },
   {
    "link": "preview.html",
    "text": "the page"
   },
   {
    "text": " with a chart saved as "
   },
   {
    "code": true,
    "text": "chart.png"
   },
   {
    "text": ". It is also running at "
   },
   {
    "link": "http://localhost:5173",
    "text": "http://localhost:5173"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "line one\nline two\n   indented three",
  "runs": [
   {
    "text": "line one\nline two\n   indented three"
   }
  ]
 },
 {
  "input": "hard break  \nnext\\\nafter",
  "runs": [
   {
    "text": "hard break  \nnext\nafter"
   }
  ]
 },
 {
  "input": "*it* _it_ **b** __b__ ***bi*** ~~s~~ ~one~ a*b*c a_b_c snake_case_name 2*3*4",
  "runs": [
   {
    "italic": true,
    "text": "it"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "it"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "italic": true,
    "text": "bi"
   },
   {
    "text": " "
   },
   {
    "strike": true,
    "text": "s"
   },
   {
    "text": " "
   },
   {
    "strike": true,
    "text": "one"
   },
   {
    "text": " a"
   },
   {
    "italic": true,
    "text": "b"
   },
   {
    "text": "c a_b_c snake_case_name 2"
   },
   {
    "italic": true,
    "text": "3"
   },
   {
    "text": "4"
   }
  ]
 },
 {
  "input": "![the mark](https://img.example.com/a/mark.png) and [Open](https://cdn.example.com/logo?id=7 \"title\") <https://auto.example.com> <me@example.com> www.example.com me@example.com ftp://x.example.com/a",
  "runs": [
   {
    "text": "the mark and "
   },
   {
    "link": "https://cdn.example.com/logo?id=7",
    "text": "Open"
   },
   {
    "text": " "
   },
   {
    "link": "https://auto.example.com",
    "text": "https://auto.example.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:me@example.com",
    "text": "me@example.com"
   },
   {
    "text": " "
   },
   {
    "link": "http://www.example.com",
    "text": "www.example.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:me@example.com",
    "text": "me@example.com"
   },
   {
    "text": " "
   },
   {
    "link": "ftp://x.example.com/a",
    "text": "ftp://x.example.com/a"
   }
  ]
 },
 {
  "input": "<b>bold</b> a < b > c &amp; &lt; &copy; &#65; &#x42; &nosuch; \\* \\_ \\\\ \\a",
  "runs": [
   {
    "text": "<b>bold</b> a < b > c & < © A B &nosuch; * _ \\ \\a"
   }
  ]
 },
 {
  "input": "`` a ` b `` ` x ` `  two  ` `a\nb`",
  "runs": [
   {
    "code": true,
    "text": "a ` b"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "x"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": " two "
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "a b"
   }
  ]
 },
 {
  "input": "[link `code` **b**](http://a.b/c) [ref] [text][ref] [empty]() [sp]( <a b> ) [x](a(b)c) [y](a b)",
  "runs": [
   {
    "link": "http://a.b/c",
    "text": "link code b"
   },
   {
    "text": " [ref] [text][ref] empty "
   },
   {
    "link": "a%20b",
    "text": "sp"
   },
   {
    "text": " "
   },
   {
    "link": "a(b)c",
    "text": "x"
   },
   {
    "text": " [y](a b)"
   }
  ]
 },
 {
  "input": "Visit https://example.com/path?x=1&y=2. Or (https://example.com/a_(b)) and https://example.com/x), http://a.b/c! https://e.com/a*b*",
  "runs": [
   {
    "text": "Visit "
   },
   {
    "link": "https://example.com/path?x=1&y=2",
    "text": "https://example.com/path?x=1&y=2"
   },
   {
    "text": ". Or ("
   },
   {
    "link": "https://example.com/a_(b)",
    "text": "https://example.com/a_(b)"
   },
   {
    "text": ") and "
   },
   {
    "link": "https://example.com/x",
    "text": "https://example.com/x"
   },
   {
    "text": "), "
   },
   {
    "link": "http://a.b/c",
    "text": "http://a.b/c"
   },
   {
    "text": "! "
   },
   {
    "link": "https://e.com/a*b",
    "text": "https://e.com/a*b"
   },
   {
    "text": "*"
   }
  ]
 },
 {
  "input": "# not heading\n- not list\n> not quote",
  "runs": [
   {
    "text": "# not heading\n- not list\n> not quote"
   }
  ]
 },
 {
  "input": "**unclosed *nested* and `tick",
  "runs": [
   {
    "text": "**unclosed "
   },
   {
    "italic": true,
    "text": "nested"
   },
   {
    "text": " and `tick"
   }
  ]
 },
 {
  "input": "a**b**c **a b** ** a ** *a **b** c* **a *b* c** ****x**** *_x_* **bold**text __bold__text",
  "runs": [
   {
    "text": "a"
   },
   {
    "bold": true,
    "text": "b"
   },
   {
    "text": "c "
   },
   {
    "bold": true,
    "text": "a b"
   },
   {
    "text": " ** a ** "
   },
   {
    "italic": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "italic": true,
    "text": " c"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "bold": true,
    "text": " c"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "x"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "x"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "bold"
   },
   {
    "text": "text __bold__text"
   }
  ]
 },
 {
  "input": "tab\there  two spaces   three",
  "runs": [
   {
    "text": "tab\there  two spaces   three"
   }
  ]
 },
 {
  "input": "https://example.com/a.png, and http://localhost:3000/app; \"http://q.example.com/x\" 'https://s.example.com'",
  "runs": [
   {
    "link": "https://example.com/a.png",
    "text": "https://example.com/a.png"
   },
   {
    "text": ", and "
   },
   {
    "link": "http://localhost:3000/app",
    "text": "http://localhost:3000/app"
   },
   {
    "text": "; \""
   },
   {
    "link": "http://q.example.com/x",
    "text": "http://q.example.com/x"
   },
   {
    "text": "\" '"
   },
   {
    "link": "https://s.example.com",
    "text": "https://s.example.com"
   },
   {
    "text": "'"
   }
  ]
 },
 {
  "input": "[a](https://x.example.com)[b](mailto:m@e.com) [c](#frag) [d](/abs/path.md) [e](<file with space.pdf>) [f](relative/x.html:3)",
  "runs": [
   {
    "link": "https://x.example.com",
    "text": "a"
   },
   {
    "link": "mailto:m@e.com",
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "link": "#frag",
    "text": "c"
   },
   {
    "text": " "
   },
   {
    "link": "/abs/path.md",
    "text": "d"
   },
   {
    "text": " "
   },
   {
    "link": "file%20with%20space.pdf",
    "text": "e"
   },
   {
    "text": " "
   },
   {
    "link": "relative/x.html:3",
    "text": "f"
   }
  ]
 },
 {
  "input": "[**b**](x) **[b](y)** *[i `c`](z)* [a *i* b](w) ~~[s](v)~~",
  "runs": [
   {
    "link": "x",
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "link": "y",
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "link": "z",
    "text": "i c"
   },
   {
    "text": " "
   },
   {
    "link": "w",
    "text": "a i b"
   },
   {
    "text": " "
   },
   {
    "link": "v",
    "strike": true,
    "text": "s"
   }
  ]
 },
 {
  "input": "[outer [inner](in) text](out) [a\\]b](u) [a](u\\)v) [t](u 'single') [t](u (paren)) [t](<u>) [t](u \"bad) x",
  "runs": [
   {
    "text": "[outer "
   },
   {
    "link": "in",
    "text": "inner"
   },
   {
    "text": " text](out) "
   },
   {
    "link": "u",
    "text": "a]b"
   },
   {
    "text": " "
   },
   {
    "link": "u)v",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "u",
    "text": "t"
   },
   {
    "text": " "
   },
   {
    "link": "u",
    "text": "t"
   },
   {
    "text": " "
   },
   {
    "link": "u",
    "text": "t"
   },
   {
    "text": " [t](u \"bad) x"
   }
  ]
 },
 {
  "input": "![alt *em*](src.png) ![](empty.png) [![img](i.png)](l)",
  "runs": [
   {
    "text": "alt em ￼ "
   },
   {
    "link": "l",
    "text": "img"
   }
  ]
 },
 {
  "input": "a@b.c first.last+tag@sub.example.co.uk. a@b.c- a@b_c.d mailto:x@y.zz xmpp:foo@bar.baz/txt",
  "runs": [
   {
    "link": "mailto:a@b.c",
    "text": "a@b.c"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:first.last+tag@sub.example.co.uk",
    "text": "first.last+tag@sub.example.co.uk"
   },
   {
    "text": ". a@b.c- "
   },
   {
    "link": "mailto:a@b_c.d",
    "text": "a@b_c.d"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:x@y.zz",
    "text": "mailto:x@y.zz"
   },
   {
    "text": " "
   },
   {
    "link": "xmpp:foo@bar.baz/txt",
    "text": "xmpp:foo@bar.baz/txt"
   }
  ]
 },
 {
  "input": "~~a~~b~~ ~~~three~~~ ~a~ ~~a~ a~b~c ~ a ~ ~~ a ~~",
  "runs": [
   {
    "strike": true,
    "text": "a"
   },
   {
    "text": "b~~ ~~~three~~~ "
   },
   {
    "strike": true,
    "text": "a"
   },
   {
    "text": " ~~a~ a"
   },
   {
    "strike": true,
    "text": "b"
   },
   {
    "text": "c ~ a ~ ~~ a ~~"
   }
  ]
 },
 {
  "input": "*a _b_ c* _a *b* c_ **a** ** *** *** __init__ _a_b_ *a*b* foo*bar* *foo*bar _foo_bar foo_bar_ (*a*) \"*a*\" *(a)* *\"a\"*a",
  "runs": [
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c "
   },
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c "
   },
   {
    "bold": true,
    "text": "a"
   },
   {
    "text": " ** *** *** "
   },
   {
    "bold": true,
    "text": "init"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "a_b"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": "b* foo"
   },
   {
    "italic": true,
    "text": "bar"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "foo"
   },
   {
    "text": "bar "
   },
   {
    "italic": true,
    "text": "foo_bar foo_bar"
   },
   {
    "text": " ("
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": ") \""
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": "\" "
   },
   {
    "italic": true,
    "text": "(a)"
   },
   {
    "text": " *\"a\"*a"
   }
  ]
 },
 {
  "input": "<https://a.b/c d> <notaurl> <a href=\"x\">t</a> <!-- c --> <br> <br/> a<b a>b 1 < 2 > 1",
  "runs": [
   {
    "text": "<"
   },
   {
    "link": "https://a.b/c",
    "text": "https://a.b/c"
   },
   {
    "text": " d> <notaurl> <a href=\"x\">t</a> <!-- c --> <br> <br/> a<b a>b 1 < 2 > 1"
   }
  ]
 },
 {
  "input": "&amp;amp; &#0; &#xD800; &#1234567890; &AMP; &quot;q&quot; &apos; &nbsp;| &hellip; &mdash; &rarr; &alpha; &frac12; &NotEqualTilde;",
  "runs": [
   {
    "text": "&amp; � � &#1234567890; & \"q\" '  | … — → α ½ ≂̸"
   }
  ]
 },
 {
  "input": "\\[not link\\](x) \\`not code\\` \\*not em\\* \\<b\\> \\&amp; \\~ \\# back\\\\slash a\\\nb",
  "runs": [
   {
    "text": "[not link](x) `not code` *not em* <b> &amp; ~ # back\\slash a\nb"
   }
  ]
 },
 {
  "input": "`code with \\* and &amp; and **b**` ``` ` ``` `unclosed ``two` `a``b`",
  "runs": [
   {
    "code": true,
    "text": "code with \\* and &amp; and **b**"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "`"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "unclosed ``two"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "a``b"
   }
  ]
 },
 {
  "input": "***a** b* ***a* b** *a **b*** **a *b*** ***a***b ____a____ *a**b**c* **a*b*c**",
  "runs": [
   {
    "bold": true,
    "italic": true,
    "text": "a"
   },
   {
    "italic": true,
    "text": " b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "italic": true,
    "text": "a"
   },
   {
    "bold": true,
    "text": " b"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "italic": true,
    "text": "a"
   },
   {
    "text": "b "
   },
   {
    "bold": true,
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "italic": true,
    "text": "c"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "a"
   },
   {
    "bold": true,
    "italic": true,
    "text": "b"
   },
   {
    "bold": true,
    "text": "c"
   }
  ]
 },
 {
  "input": "http://localhost:5173. (http://localhost:5173) [http://localhost:5173] http://localhost:5173/a_b_c_ http://x.y/a~b~ **http://x.y/z** `http://c.d/e` http://x.y/z?a=1.",
  "runs": [
   {
    "link": "http://localhost:5173",
    "text": "http://localhost:5173"
   },
   {
    "text": ". ("
   },
   {
    "link": "http://localhost:5173",
    "text": "http://localhost:5173"
   },
   {
    "text": ") [http://localhost:5173] "
   },
   {
    "link": "http://localhost:5173/a_b_c",
    "text": "http://localhost:5173/a_b_c"
   },
   {
    "text": "_ "
   },
   {
    "link": "http://x.y/a~b",
    "text": "http://x.y/a~b"
   },
   {
    "text": "~ "
   },
   {
    "bold": true,
    "link": "http://x.y/z",
    "text": "http://x.y/z"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "http://c.d/e"
   },
   {
    "text": " "
   },
   {
    "link": "http://x.y/z?a=1",
    "text": "http://x.y/z?a=1"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "trailing spaces   \n leading space\n\ttab lead",
  "runs": [
   {
    "text": "trailing spaces   \n leading space\n\ttab lead"
   }
  ]
 },
 {
  "input": "[a](javascript:alert(1)) [b](file:///etc/hosts) [c](claude://x) [d](http://[::1]:80/) [e](HTTP://EXAMPLE.COM)",
  "runs": [
   {
    "link": "javascript:alert(1)",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "file:///etc/hosts",
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "link": "claude://x",
    "text": "c"
   },
   {
    "text": " "
   },
   {
    "link": "http://[::1]:80/",
    "text": "d"
   },
   {
    "text": " "
   },
   {
    "link": "HTTP://EXAMPLE.COM",
    "text": "e"
   }
  ]
 },
 {
  "input": "1 * 2 * 3 a * b* *a * _ a _ ** a** * list?",
  "runs": [
   {
    "text": "1 * 2 * 3 a * b* "
   },
   {
    "italic": true,
    "text": "a * _ a _ ** a"
   },
   {
    "text": "* * list?"
   }
  ]
 },
 {
  "input": "[x]: http://def.example.com\n\n[x] and [x][] and [y][x]\n",
  "runs": [
   {
    "text": "\n"
   },
   {
    "link": "http://def.example.com",
    "text": "x"
   },
   {
    "text": " and "
   },
   {
    "link": "http://def.example.com",
    "text": "x"
   },
   {
    "text": " and "
   },
   {
    "link": "http://def.example.com",
    "text": "y"
   },
   {
    "text": "\n"
   }
  ]
 },
 {
  "input": "# *em* heading",
  "runs": [
   {
    "text": "# "
   },
   {
    "italic": true,
    "text": "em"
   },
   {
    "text": " heading"
   }
  ]
 },
 {
  "input": "> *em* quote",
  "runs": [
   {
    "text": "> "
   },
   {
    "italic": true,
    "text": "em"
   },
   {
    "text": " quote"
   }
  ]
 },
 {
  "input": "    *indented*",
  "runs": [
   {
    "text": "    "
   },
   {
    "italic": true,
    "text": "indented"
   }
  ]
 },
 {
  "input": "text\n    *indented cont*",
  "runs": [
   {
    "text": "text\n    "
   },
   {
    "italic": true,
    "text": "indented cont"
   }
  ]
 },
 {
  "input": "<div>\n*hi*\n</div>",
  "runs": [
   {
    "text": "<div>\n"
   },
   {
    "italic": true,
    "text": "hi"
   },
   {
    "text": "\n</div>"
   }
  ]
 },
 {
  "input": "Title *em*\n===",
  "runs": [
   {
    "text": "Title "
   },
   {
    "italic": true,
    "text": "em"
   },
   {
    "text": "\n==="
   }
  ]
 },
 {
  "input": "- *a*\n- b",
  "runs": [
   {
    "text": "- "
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": "\n- b"
   }
  ]
 },
 {
  "input": "1) *x*\n2. **y**",
  "runs": [
   {
    "text": "1) "
   },
   {
    "italic": true,
    "text": "x"
   },
   {
    "text": "\n2. "
   },
   {
    "bold": true,
    "text": "y"
   }
  ]
 },
 {
  "input": "*a\n\nb*",
  "runs": [
   {
    "italic": true,
    "text": "a\n\nb"
   }
  ]
 },
 {
  "input": "   lead *three* spaces",
  "runs": [
   {
    "text": "   lead "
   },
   {
    "italic": true,
    "text": "three"
   },
   {
    "text": " spaces"
   }
  ]
 },
 {
  "input": "*a\nb* **c\nd**",
  "runs": [
   {
    "italic": true,
    "text": "a\nb"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "text": "c\nd"
   }
  ]
 },
 {
  "input": "\\\nx",
  "runs": [
   {
    "text": "\nx"
   }
  ]
 },
 {
  "input": "a  \nb",
  "runs": [
   {
    "text": "a  \nb"
   }
  ]
 },
 {
  "input": "[x]: http://def.example.com\n[x] is here and [X] too",
  "runs": [
   {
    "link": "http://def.example.com",
    "text": "x"
   },
   {
    "text": " is here and "
   },
   {
    "link": "http://def.example.com",
    "text": "X"
   },
   {
    "text": " too"
   }
  ]
 },
 {
  "input": "text first\n[x]: http://def.example.com\n[x]",
  "runs": [
   {
    "text": "text first\n[x]: "
   },
   {
    "link": "http://def.example.com",
    "text": "http://def.example.com"
   },
   {
    "text": "\n[x]"
   }
  ]
 },
 {
  "input": "a `b\nc` d ``e``f",
  "runs": [
   {
    "text": "a "
   },
   {
    "code": true,
    "text": "b c"
   },
   {
    "text": " d "
   },
   {
    "code": true,
    "text": "e"
   },
   {
    "text": "f"
   }
  ]
 },
 {
  "input": "<span>*inside*</span> <img src=\"x\"> </notclosed <123>",
  "runs": [
   {
    "text": "<span>"
   },
   {
    "italic": true,
    "text": "inside"
   },
   {
    "text": "</span> <img src=\"x\"> </notclosed <123>"
   }
  ]
 },
 {
  "input": "*a*​ nbsp *b* ¿*c*? «*d*» *«e»* a*\"b\"*c “*q*” **“q”**x",
  "runs": [
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": "​ nbsp "
   },
   {
    "italic": true,
    "text": "b"
   },
   {
    "text": " ¿"
   },
   {
    "italic": true,
    "text": "c"
   },
   {
    "text": "? «"
   },
   {
    "italic": true,
    "text": "d"
   },
   {
    "text": "» "
   },
   {
    "italic": true,
    "text": "«e»"
   },
   {
    "text": " a*\"b\"*c “"
   },
   {
    "italic": true,
    "text": "q"
   },
   {
    "text": "” **“q”**x"
   }
  ]
 },
 {
  "input": "~~a *b~~ c* ~~*a*~~ *~~a~~* ~~a~~~ ~~~a~~",
  "runs": [
   {
    "strike": true,
    "text": "a *b"
   },
   {
    "text": " c* "
   },
   {
    "italic": true,
    "strike": true,
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "strike": true,
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "strike": true,
    "text": "a~~~ ~~~a"
   }
  ]
 },
 {
  "input": "\\~~a~~ ~\\~a~~ a ~~ b ~~ c ~~a ~~ ~~ a~~",
  "runs": [
   {
    "text": "~~a~~ ~~a~~ a ~~ b ~~ c "
   },
   {
    "strike": true,
    "text": "a ~~ ~~ a"
   }
  ]
 },
 {
  "input": "[a] (b) [a]\n(b) [a](\nb) [a](b\n\"t\") [a]( b ) [a](b \"t\" ) [a](b\"t\")",
  "runs": [
   {
    "text": "[a] (b) [a]\n(b) "
   },
   {
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b%22t%22",
    "text": "a"
   }
  ]
 },
 {
  "input": "[a](<b)c>) [a](<b)c) [a](b\\ c) [a](b&amp;c) [a](b%20c) [a](b c) [a](<>) [a](\"t\")",
  "runs": [
   {
    "link": "b)c",
    "text": "a"
   },
   {
    "text": " [a](<b)c) [a](b\\ c) "
   },
   {
    "link": "b&c",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b%20c",
    "text": "a"
   },
   {
    "text": " [a](b c) a "
   },
   {
    "link": "%22t%22",
    "text": "a"
   }
  ]
 },
 {
  "input": "![a](b) ![a][x] ![x] !\\[a](b) !![a](b)\n\n[x]: y",
  "runs": [
   {
    "text": "a ![a][x] ![x] ![a](b) !a\n\n[x]: y"
   }
  ]
 },
 {
  "input": "www.a.b www.a www. www.a_b.c www.a.b_c www._a.b.c (www.a.b) *www.a.b* awww.a.b _www.a.b_ ~www.a.b~ \"www.a.b\"",
  "runs": [
   {
    "link": "http://www.a.b",
    "text": "www.a.b"
   },
   {
    "text": " "
   },
   {
    "link": "http://www.a",
    "text": "www.a"
   },
   {
    "text": " "
   },
   {
    "link": "http://www",
    "text": "www"
   },
   {
    "text": ". www.a_b.c www.a.b_c "
   },
   {
    "link": "http://www._a.b.c",
    "text": "www._a.b.c"
   },
   {
    "text": " ("
   },
   {
    "link": "http://www.a.b",
    "text": "www.a.b"
   },
   {
    "text": ") "
   },
   {
    "italic": true,
    "link": "http://www.a.b",
    "text": "www.a.b"
   },
   {
    "text": " awww.a.b "
   },
   {
    "italic": true,
    "text": "www.a.b"
   },
   {
    "text": " "
   },
   {
    "link": "http://www.a.b",
    "strike": true,
    "text": "www.a.b"
   },
   {
    "text": " \"www.a.b\""
   }
  ]
 },
 {
  "input": "http://a http://a_b.c http://a.b_c/d HTTP://A.B hTTps://a.b xhttp://a.b ftp://a.b ftps://a.b http:/a.b http://.a http://-a.b/ git://a.b",
  "runs": [
   {
    "link": "http://a",
    "text": "http://a"
   },
   {
    "text": " http://a_b.c http://a.b_c/d "
   },
   {
    "link": "HTTP://A.B",
    "text": "HTTP://A.B"
   },
   {
    "text": " "
   },
   {
    "link": "hTTps://a.b",
    "text": "hTTps://a.b"
   },
   {
    "text": " xhttp://a.b "
   },
   {
    "link": "ftp://a.b",
    "text": "ftp://a.b"
   },
   {
    "text": " ftps://a.b http:/a.b http://.a http://-a.b/ git://a.b"
   }
  ]
 },
 {
  "input": "foo@bar.com. foo@bar foo@bar.c0m foo@bar.c0 .foo@bar.com foo.@bar.com a@b@c.d a+b@c.d- _a_@b.c *a@b.c* mailto:a@b.c mailtoo:a@b.c xmailto:a@b.c",
  "runs": [
   {
    "link": "mailto:foo@bar.com",
    "text": "foo@bar.com"
   },
   {
    "text": ". foo@bar "
   },
   {
    "link": "mailto:foo@bar.c0m",
    "text": "foo@bar.c0m"
   },
   {
    "text": " foo@bar.c0 "
   },
   {
    "link": "mailto:.foo@bar.com",
    "text": ".foo@bar.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:foo.@bar.com",
    "text": "foo.@bar.com"
   },
   {
    "text": " a@"
   },
   {
    "link": "mailto:b@c.d",
    "text": "b@c.d"
   },
   {
    "text": " a+b@c.d- "
   },
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": "@b.c "
   },
   {
    "italic": true,
    "link": "mailto:a@b.c",
    "text": "a@b.c"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:a@b.c",
    "text": "mailto:a@b.c"
   },
   {
    "text": " mailtoo:"
   },
   {
    "link": "mailto:a@b.c",
    "text": "a@b.c"
   },
   {
    "text": " xmailto:"
   },
   {
    "link": "mailto:a@b.c",
    "text": "a@b.c"
   }
  ]
 },
 {
  "input": "plain words only",
  "runs": [
   {
    "text": "plain words only"
   }
  ]
 },
 {
  "input": "**bold** and *italic* and `code` and ~~gone~~",
  "runs": [
   {
    "bold": true,
    "text": "bold"
   },
   {
    "text": " and "
   },
   {
    "italic": true,
    "text": "italic"
   },
   {
    "text": " and "
   },
   {
    "code": true,
    "text": "code"
   },
   {
    "text": " and "
   },
   {
    "strike": true,
    "text": "gone"
   }
  ]
 },
 {
  "input": "a * b * c",
  "runs": [
   {
    "text": "a * b * c"
   }
  ]
 },
 {
  "input": "snake_case and __dunder__ and _under_",
  "runs": [
   {
    "text": "snake_case and "
   },
   {
    "bold": true,
    "text": "dunder"
   },
   {
    "text": " and "
   },
   {
    "italic": true,
    "text": "under"
   }
  ]
 },
 {
  "input": "2 * 3 = 6, 4*5=20",
  "runs": [
   {
    "text": "2 * 3 = 6, 4*5=20"
   }
  ]
 },
 {
  "input": "**Note:** see `README.md`.",
  "runs": [
   {
    "bold": true,
    "text": "Note:"
   },
   {
    "text": " see "
   },
   {
    "code": true,
    "text": "README.md"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "Use `npm run build`, then open http://localhost:3000/app.",
  "runs": [
   {
    "text": "Use "
   },
   {
    "code": true,
    "text": "npm run build"
   },
   {
    "text": ", then open "
   },
   {
    "link": "http://localhost:3000/app",
    "text": "http://localhost:3000/app"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "See [the docs](https://example.com/docs \"Docs\") for more.",
  "runs": [
   {
    "text": "See "
   },
   {
    "link": "https://example.com/docs",
    "text": "the docs"
   },
   {
    "text": " for more."
   }
  ]
 },
 {
  "input": "![logo](https://img.example.com/logo.png)",
  "runs": [
   {
    "text": "logo"
   }
  ]
 },
 {
  "input": "<https://example.com/x> and <someone@example.com>",
  "runs": [
   {
    "link": "https://example.com/x",
    "text": "https://example.com/x"
   },
   {
    "text": " and "
   },
   {
    "link": "mailto:someone@example.com",
    "text": "someone@example.com"
   }
  ]
 },
 {
  "input": "Email me at someone@example.com, or visit www.example.com/a?b=c.",
  "runs": [
   {
    "text": "Email me at "
   },
   {
    "link": "mailto:someone@example.com",
    "text": "someone@example.com"
   },
   {
    "text": ", or visit "
   },
   {
    "link": "http://www.example.com/a?b=c",
    "text": "www.example.com/a?b=c"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "Tom &amp; Jerry &lt;3 &copy; 2026 &#8212; &#x2014; &unknown;",
  "runs": [
   {
    "text": "Tom & Jerry <3 © 2026 — — &unknown;"
   }
  ]
 },
 {
  "input": "escaped \\*stars\\* and \\_under\\_ and \\`ticks\\` and \\\\ and \\[x\\]",
  "runs": [
   {
    "text": "escaped *stars* and _under_ and `ticks` and \\ and [x]"
   }
  ]
 },
 {
  "input": "``code with ` tick`` and ` spaced ` and `` ` ``",
  "runs": [
   {
    "code": true,
    "text": "code with ` tick"
   },
   {
    "text": " and "
   },
   {
    "code": true,
    "text": "spaced"
   },
   {
    "text": " and "
   },
   {
    "code": true,
    "text": "`"
   }
  ]
 },
 {
  "input": "line one\nline two",
  "runs": [
   {
    "text": "line one\nline two"
   }
  ]
 },
 {
  "input": "*across\nlines*",
  "runs": [
   {
    "italic": true,
    "text": "across\nlines"
   }
  ]
 },
 {
  "input": "***both*** and **bold *nested italic* bold** and *it **nested bold** it*",
  "runs": [
   {
    "bold": true,
    "italic": true,
    "text": "both"
   },
   {
    "text": " and "
   },
   {
    "bold": true,
    "text": "bold "
   },
   {
    "bold": true,
    "italic": true,
    "text": "nested italic"
   },
   {
    "bold": true,
    "text": " bold"
   },
   {
    "text": " and "
   },
   {
    "italic": true,
    "text": "it "
   },
   {
    "bold": true,
    "italic": true,
    "text": "nested bold"
   },
   {
    "italic": true,
    "text": " it"
   }
  ]
 },
 {
  "input": "~~strike **bold** inside~~ and ~single~",
  "runs": [
   {
    "strike": true,
    "text": "strike "
   },
   {
    "bold": true,
    "strike": true,
    "text": "bold"
   },
   {
    "strike": true,
    "text": " inside"
   },
   {
    "text": " and "
   },
   {
    "strike": true,
    "text": "single"
   }
  ]
 },
 {
  "input": "[**bold link**](https://e.com) and **[link in bold](https://e.com)**",
  "runs": [
   {
    "link": "https://e.com",
    "text": "bold link"
   },
   {
    "text": " and "
   },
   {
    "bold": true,
    "link": "https://e.com",
    "text": "link in bold"
   }
  ]
 },
 {
  "input": "[a](<https://e.com/with space>) [b](https://e.com/a_(b)) [c](https://e.com/x \"t\")",
  "runs": [
   {
    "link": "https://e.com/with%20space",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "https://e.com/a_(b)",
    "text": "b"
   },
   {
    "text": " "
   },
   {
    "link": "https://e.com/x",
    "text": "c"
   }
  ]
 },
 {
  "input": "(https://example.com/paren) https://example.com/a,b; https://example.com/q?x=1&y=2!",
  "runs": [
   {
    "text": "("
   },
   {
    "link": "https://example.com/paren",
    "text": "https://example.com/paren"
   },
   {
    "text": ") "
   },
   {
    "link": "https://example.com/a,b",
    "text": "https://example.com/a,b"
   },
   {
    "text": "; "
   },
   {
    "link": "https://example.com/q?x=1&y=2",
    "text": "https://example.com/q?x=1&y=2"
   },
   {
    "text": "!"
   }
  ]
 },
 {
  "input": "C:\\Users\\me\\file.txt and \\\\server\\share",
  "runs": [
   {
    "text": "C:\\Users\\me\\file.txt and \\server\\share"
   }
  ]
 },
 {
  "input": "1 < 2 and 3 > 2 and a<b>c and <div class=\"x\">",
  "runs": [
   {
    "text": "1 < 2 and 3 > 2 and a<b>c and <div class=\"x\">"
   }
  ]
 },
 {
  "input": "price is $5 & up; 50% off; a_b; a*b",
  "runs": [
   {
    "text": "price is $5 & up; 50% off; a_b; a*b"
   }
  ]
 },
 {
  "input": "*emph*text and text*emph* and text*emph*text",
  "runs": [
   {
    "italic": true,
    "text": "emph"
   },
   {
    "text": "text and text"
   },
   {
    "italic": true,
    "text": "emph"
   },
   {
    "text": " and text"
   },
   {
    "italic": true,
    "text": "emph"
   },
   {
    "text": "text"
   }
  ]
 },
 {
  "input": "_emph_text and text_emph_ and text_emph_text",
  "runs": [
   {
    "italic": true,
    "text": "emph_text and text_emph"
   },
   {
    "text": " and text_emph_text"
   }
  ]
 },
 {
  "input": "**a**b**c** and __a__b__c__",
  "runs": [
   {
    "bold": true,
    "text": "a"
   },
   {
    "text": "b"
   },
   {
    "bold": true,
    "text": "c"
   },
   {
    "text": " and "
   },
   {
    "bold": true,
    "text": "a__b__c"
   }
  ]
 },
 {
  "input": "[unclosed link](https://e.com and [text] alone and [a][b]",
  "runs": [
   {
    "text": "[unclosed link]("
   },
   {
    "link": "https://e.com",
    "text": "https://e.com"
   },
   {
    "text": " and [text] alone and [a][b]"
   }
  ]
 },
 {
  "input": "`unclosed code and **unclosed bold",
  "runs": [
   {
    "text": "`unclosed code and **unclosed bold"
   }
  ]
 },
 {
  "input": "!not image and ![alt]( and ![alt](x.png)",
  "runs": [
   {
    "text": "!not image and ![alt]( and alt"
   }
  ]
 },
 {
  "input": "http://localhost:5173, http://127.0.0.1:8080/ and https://example.com.",
  "runs": [
   {
    "link": "http://localhost:5173",
    "text": "http://localhost:5173"
   },
   {
    "text": ", "
   },
   {
    "link": "http://127.0.0.1:8080/",
    "text": "http://127.0.0.1:8080/"
   },
   {
    "text": " and "
   },
   {
    "link": "https://example.com",
    "text": "https://example.com"
   },
   {
    "text": "."
   }
  ]
 },
 {
  "input": "ftp://files.example.com/x and mailto:me@example.com and file:///tmp/x",
  "runs": [
   {
    "link": "ftp://files.example.com/x",
    "text": "ftp://files.example.com/x"
   },
   {
    "text": " and "
   },
   {
    "link": "mailto:me@example.com",
    "text": "mailto:me@example.com"
   },
   {
    "text": " and file:///tmp/x"
   }
  ]
 },
 {
  "input": "\"quoted **bold**\" and 'single *em*' and (paren `code`)",
  "runs": [
   {
    "text": "\"quoted "
   },
   {
    "bold": true,
    "text": "bold"
   },
   {
    "text": "\" and 'single "
   },
   {
    "italic": true,
    "text": "em"
   },
   {
    "text": "' and (paren "
   },
   {
    "code": true,
    "text": "code"
   },
   {
    "text": ")"
   }
  ]
 },
 {
  "input": "tabs\tand  double  spaces   kept",
  "runs": [
   {
    "text": "tabs\tand  double  spaces   kept"
   }
  ]
 },
 {
  "input": " leading and trailing ",
  "runs": [
   {
    "text": " leading and trailing "
   }
  ]
 },
 {
  "input": "é*accent*é and ü**b**ü and 日本*語*です",
  "runs": [
   {
    "text": "é"
   },
   {
    "italic": true,
    "text": "accent"
   },
   {
    "text": "é and ü"
   },
   {
    "bold": true,
    "text": "b"
   },
   {
    "text": "ü and 日本"
   },
   {
    "italic": true,
    "text": "語"
   },
   {
    "text": "です"
   }
  ]
 },
 {
  "input": "emoji 👍 *ok* 👍**b**👍",
  "runs": [
   {
    "text": "emoji 👍 "
   },
   {
    "italic": true,
    "text": "ok"
   },
   {
    "text": " 👍"
   },
   {
    "bold": true,
    "text": "b"
   },
   {
    "text": "👍"
   }
  ]
 },
 {
  "input": "a\\\nb",
  "runs": [
   {
    "text": "a\nb"
   }
  ]
 },
 {
  "input": "a  \nb",
  "runs": [
   {
    "text": "a  \nb"
   }
  ]
 },
 {
  "input": "[x]: https://ref.example.com\nsee [x] and [x][] and [the x][x]",
  "runs": [
   {
    "text": "see "
   },
   {
    "link": "https://ref.example.com",
    "text": "x"
   },
   {
    "text": " and "
   },
   {
    "link": "https://ref.example.com",
    "text": "x"
   },
   {
    "text": " and "
   },
   {
    "link": "https://ref.example.com",
    "text": "the x"
   }
  ]
 },
 {
  "input": "&nbsp;&nbsp;indented with entities",
  "runs": [
   {
    "text": "  indented with entities"
   }
  ]
 },
 {
  "input": "**bold**: text",
  "runs": [
   {
    "bold": true,
    "text": "bold"
   },
   {
    "text": ": text"
   }
  ]
 },
 {
  "input": "*a*: b, **c**. `d`!",
  "runs": [
   {
    "italic": true,
    "text": "a"
   },
   {
    "text": ": b, "
   },
   {
    "bold": true,
    "text": "c"
   },
   {
    "text": ". "
   },
   {
    "code": true,
    "text": "d"
   },
   {
    "text": "!"
   }
  ]
 },
 {
  "input": "~~a~~ ~~b ~~ ~~ c~~ ~~d~~e",
  "runs": [
   {
    "strike": true,
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "strike": true,
    "text": "b ~~ ~~ c"
   },
   {
    "text": " "
   },
   {
    "strike": true,
    "text": "d"
   },
   {
    "text": "e"
   }
  ]
 },
 {
  "input": "www.example.com www.example.com/ http://www.example.com (see www.example.com)",
  "runs": [
   {
    "link": "http://www.example.com",
    "text": "www.example.com"
   },
   {
    "text": " "
   },
   {
    "link": "http://www.example.com/",
    "text": "www.example.com/"
   },
   {
    "text": " "
   },
   {
    "link": "http://www.example.com",
    "text": "http://www.example.com"
   },
   {
    "text": " (see "
   },
   {
    "link": "http://www.example.com",
    "text": "www.example.com"
   },
   {
    "text": ")"
   }
  ]
 },
 {
  "input": "me@example.com. <me@example.com> mailto:me@example.com",
  "runs": [
   {
    "link": "mailto:me@example.com",
    "text": "me@example.com"
   },
   {
    "text": ". "
   },
   {
    "link": "mailto:me@example.com",
    "text": "me@example.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:me@example.com",
    "text": "mailto:me@example.com"
   }
  ]
 },
 {
  "input": "https://example.com/a*b* and *https://example.com/c*",
  "runs": [
   {
    "link": "https://example.com/a*b",
    "text": "https://example.com/a*b"
   },
   {
    "text": "* and "
   },
   {
    "italic": true,
    "link": "https://example.com/c",
    "text": "https://example.com/c"
   }
  ]
 },
 {
  "input": "[link](https://example.com/a?b=1&c=2) & [other](/local/path.md) & [mail](mailto:a@b.co)",
  "runs": [
   {
    "link": "https://example.com/a?b=1&c=2",
    "text": "link"
   },
   {
    "text": " & "
   },
   {
    "link": "/local/path.md",
    "text": "other"
   },
   {
    "text": " & "
   },
   {
    "link": "mailto:a@b.co",
    "text": "mail"
   }
  ]
 },
 {
  "input": "***",
  "runs": [
   {
    "text": "***"
   }
  ]
 },
 {
  "input": "--- and *** and ___",
  "runs": [
   {
    "text": "--- and *** and ___"
   }
  ]
 },
 {
  "input": "**",
  "runs": [
   {
    "text": "**"
   }
  ]
 },
 {
  "input": "* a",
  "runs": [
   {
    "text": "* a"
   }
  ]
 },
 {
  "input": "`",
  "runs": [
   {
    "text": "`"
   }
  ]
 },
 {
  "input": "\\",
  "runs": [
   {
    "text": "\\"
   }
  ]
 },
 {
  "input": "[]() [ ](x) [](x)",
  "runs": [
   {
    "text": " "
   },
   {
    "link": "x",
    "text": " "
   },
   {
    "text": " "
   }
  ]
 },
 {
  "input": "<a><b></a> </b> <!-- hidden *x* --> <?php *x* ?> <![CDATA[*x*]]>",
  "runs": [
   {
    "text": "<a><b></a> </b> <!-- hidden *x* --> <?php *x* ?> <![CDATA[*x*]]>"
   }
  ]
 },
 {
  "input": "*a `*` b*",
  "runs": [
   {
    "italic": true,
    "text": "a "
   },
   {
    "code": true,
    "italic": true,
    "text": "*"
   },
   {
    "italic": true,
    "text": " b"
   }
  ]
 },
 {
  "input": "**a `**` b**",
  "runs": [
   {
    "bold": true,
    "text": "a "
   },
   {
    "bold": true,
    "code": true,
    "text": "**"
   },
   {
    "bold": true,
    "text": " b"
   }
  ]
 },
 {
  "input": "_a `_` b_ *[a*](b)",
  "runs": [
   {
    "italic": true,
    "text": "a "
   },
   {
    "code": true,
    "italic": true,
    "text": "_"
   },
   {
    "italic": true,
    "text": " b"
   },
   {
    "text": " *"
   },
   {
    "link": "b",
    "text": "a*"
   }
  ]
 },
 {
  "input": "[a *b](c)* [a `b](c)` d",
  "runs": [
   {
    "link": "c",
    "text": "a *b"
   },
   {
    "text": "* [a "
   },
   {
    "code": true,
    "text": "b](c)"
   },
   {
    "text": " d"
   }
  ]
 },
 {
  "input": "*[a](b)* **[a](b)** ~~[a](b)~~ `[a](b)`",
  "runs": [
   {
    "italic": true,
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "bold": true,
    "link": "b",
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "link": "b",
    "strike": true,
    "text": "a"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "[a](b)"
   }
  ]
 },
 {
  "input": "https://example.com/a&amp;b https://example.com/a&b; https://example.com/a&b;c",
  "runs": [
   {
    "link": "https://example.com/a&amp;b",
    "text": "https://example.com/a&amp;b"
   },
   {
    "text": " "
   },
   {
    "link": "https://example.com/a",
    "text": "https://example.com/a"
   },
   {
    "text": "&b; "
   },
   {
    "link": "https://example.com/a&b;c",
    "text": "https://example.com/a&b;c"
   }
  ]
 },
 {
  "input": "https://a.b/(c) https://a.b/(c)) https://a.b/c) https://a.b/c(d https://a.b/c\"d\" https://a.b/c'",
  "runs": [
   {
    "link": "https://a.b/(c)",
    "text": "https://a.b/(c)"
   },
   {
    "text": " "
   },
   {
    "link": "https://a.b/(c)",
    "text": "https://a.b/(c)"
   },
   {
    "text": ") "
   },
   {
    "link": "https://a.b/c",
    "text": "https://a.b/c"
   },
   {
    "text": ") "
   },
   {
    "link": "https://a.b/c(d",
    "text": "https://a.b/c(d"
   },
   {
    "text": " "
   },
   {
    "link": "https://a.b/c%22d",
    "text": "https://a.b/c\"d"
   },
   {
    "text": "\" "
   },
   {
    "link": "https://a.b/c",
    "text": "https://a.b/c"
   },
   {
    "text": "'"
   }
  ]
 },
 {
  "input": "check:https://example.com and x.https://example.com and (http://a.b)",
  "runs": [
   {
    "text": "check:"
   },
   {
    "link": "https://example.com",
    "text": "https://example.com"
   },
   {
    "text": " and x."
   },
   {
    "link": "https://example.com",
    "text": "https://example.com"
   },
   {
    "text": " and ("
   },
   {
    "link": "http://a.b",
    "text": "http://a.b"
   },
   {
    "text": ")"
   }
  ]
 },
 {
  "input": "http://a.b<c> http://a.b/<c> http://a.b/c<d",
  "runs": [
   {
    "link": "http://a.b",
    "text": "http://a.b"
   },
   {
    "text": "<c> "
   },
   {
    "link": "http://a.b/",
    "text": "http://a.b/"
   },
   {
    "text": "<c> "
   },
   {
    "link": "http://a.b/c",
    "text": "http://a.b/c"
   },
   {
    "text": "<d"
   }
  ]
 },
 {
  "input": "a@b.co,c@d.co;e@f.co! g@h.co? (i@j.co) \"k@l.co\" <m@n.co>",
  "runs": [
   {
    "link": "mailto:a@b.co",
    "text": "a@b.co"
   },
   {
    "text": ","
   },
   {
    "link": "mailto:c@d.co",
    "text": "c@d.co"
   },
   {
    "text": ";"
   },
   {
    "link": "mailto:e@f.co",
    "text": "e@f.co"
   },
   {
    "text": "! "
   },
   {
    "link": "mailto:g@h.co",
    "text": "g@h.co"
   },
   {
    "text": "? ("
   },
   {
    "link": "mailto:i@j.co",
    "text": "i@j.co"
   },
   {
    "text": ") \""
   },
   {
    "link": "mailto:k@l.co",
    "text": "k@l.co"
   },
   {
    "text": "\" "
   },
   {
    "link": "mailto:m@n.co",
    "text": "m@n.co"
   }
  ]
 },
 {
  "input": "first.last@sub.example.com first_last@example.com first-last@ex-ample.com first+tag@example.com",
  "runs": [
   {
    "link": "mailto:first.last@sub.example.com",
    "text": "first.last@sub.example.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:first_last@example.com",
    "text": "first_last@example.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:first-last@ex-ample.com",
    "text": "first-last@ex-ample.com"
   },
   {
    "text": " "
   },
   {
    "link": "mailto:first+tag@example.com",
    "text": "first+tag@example.com"
   }
  ]
 },
 {
  "input": "user@localhost user@example user@example. user@.example.com user@example..com",
  "runs": [
   {
    "text": "user@localhost user@example user@example. "
   },
   {
    "link": "mailto:user@.example.com",
    "text": "user@.example.com"
   },
   {
    "text": " user@example..com"
   }
  ]
 },
 {
  "input": "@mention and a@ and @ and a@b and a@b.c",
  "runs": [
   {
    "text": "@mention and a@ and @ and a@b and "
   },
   {
    "link": "mailto:a@b.c",
    "text": "a@b.c"
   }
  ]
 },
 {
  "input": "*a _b_ c _d_ e*",
  "runs": [
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c "
   },
   {
    "italic": true,
    "text": "d"
   },
   {
    "text": " e"
   }
  ]
 },
 {
  "input": "**a __b__ c**",
  "runs": [
   {
    "bold": true,
    "text": "a b"
   },
   {
    "text": " c"
   }
  ]
 },
 {
  "input": "~~a ~b~ c~~",
  "runs": [
   {
    "strike": true,
    "text": "a b"
   },
   {
    "text": " c"
   }
  ]
 },
 {
  "input": "*a _b *c* d_ e*",
  "runs": [
   {
    "italic": true,
    "text": "a b c"
   },
   {
    "text": " d e"
   }
  ]
 },
 {
  "input": "*a **b _c_ d** e*",
  "runs": [
   {
    "italic": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b c"
   },
   {
    "bold": true,
    "text": " d"
   },
   {
    "text": " e"
   }
  ]
 },
 {
  "input": "_a *b* c_ tail *x*",
  "runs": [
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c tail "
   },
   {
    "italic": true,
    "text": "x"
   }
  ]
 },
 {
  "input": "*a _b_* c",
  "runs": [
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c"
   }
  ]
 },
 {
  "input": "*_b_ c*",
  "runs": [
   {
    "italic": true,
    "text": "b"
   },
   {
    "text": " c"
   }
  ]
 },
 {
  "input": "**a *b __c__ d* e**",
  "runs": [
   {
    "bold": true,
    "text": "a "
   },
   {
    "bold": true,
    "italic": true,
    "text": "b c"
   },
   {
    "italic": true,
    "text": " d"
   },
   {
    "text": " e"
   }
  ]
 },
 {
  "input": "[*a _b_ c*](u) *[a _b_ c](u) d*",
  "runs": [
   {
    "link": "u",
    "text": "a b c"
   },
   {
    "text": " "
   },
   {
    "italic": true,
    "link": "u",
    "text": "a b c"
   },
   {
    "italic": true,
    "text": " d"
   }
  ]
 },
 {
  "input": "*a `c` _b_ `c` d*",
  "runs": [
   {
    "italic": true,
    "text": "a "
   },
   {
    "code": true,
    "italic": true,
    "text": "c"
   },
   {
    "italic": true,
    "text": " b"
   },
   {
    "text": " "
   },
   {
    "code": true,
    "text": "c"
   },
   {
    "text": " d"
   }
  ]
 },
 {
  "input": "*a _b_ c **d** e*\n",
  "runs": [
   {
    "italic": true,
    "text": "a b"
   },
   {
    "text": " c "
   },
   {
    "bold": true,
    "text": "d"
   },
   {
    "text": " e\n"
   }
  ]
 }
];
