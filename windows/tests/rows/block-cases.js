// What the Mac app's own Markdown.blocks (Markdown.swift) makes of each input. Made by running that Swift; do not edit by hand.
export const BLOCK_CASES = [
 {
  "blocks": [
   {
    "text": "Hello there.\nSecond line of the same paragraph.",
    "type": "paragraph"
   },
   {
    "text": "A new paragraph.",
    "type": "paragraph"
   }
  ],
  "input": "Hello there.\nSecond line of the same paragraph.\n\nA new paragraph."
 },
 {
  "blocks": [
   {
    "level": 1,
    "text": "Title",
    "type": "heading"
   },
   {
    "level": 2,
    "text": "Second",
    "type": "heading"
   },
   {
    "level": 3,
    "text": "Third",
    "type": "heading"
   },
   {
    "level": 4,
    "text": "Fourth",
    "type": "heading"
   },
   {
    "text": "####### Seven is a paragraph\n#NoSpace\n#",
    "type": "paragraph"
   }
  ],
  "input": "# Title\n## Second\n### Third\n#### Fourth\n####### Seven is a paragraph\n#NoSpace\n#"
 },
 {
  "blocks": [
   {
    "level": 2,
    "text": "Indented heading",
    "type": "heading"
   },
   {
    "level": 1,
    "text": "#  odd",
    "type": "heading"
   },
   {
    "text": "#\ta tab is no space",
    "type": "paragraph"
   }
  ],
  "input": "  ## Indented heading  \n# #  odd\n#\ta tab is no space"
 },
 {
  "blocks": [
   {
    "text": "Text",
    "type": "paragraph"
   },
   {
    "type": "rule"
   },
   {
    "text": "More",
    "type": "paragraph"
   },
   {
    "type": "rule"
   },
   {
    "type": "rule"
   },
   {
    "text": "----",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "- -"
     }
    ],
    "type": "list"
   }
  ],
  "input": "Text\n---\nMore\n***\n___\n----\n- - -"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "one"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "two wrapped onto the next line"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "three"
     }
    ],
    "type": "list"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "1.",
      "text": "first"
     },
     {
      "indent": 0,
      "marker": "2.",
      "text": "second"
     },
     {
      "indent": 0,
      "marker": "10.",
      "text": "tenth"
     }
    ],
    "type": "list"
   },
   {
    "text": "1000. too long a number",
    "type": "paragraph"
   }
  ],
  "input": "- one\n- two\n  wrapped onto the next line\n- three\n\n1. first\n2. second\n10. tenth\n1000. too long a number"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "star"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "plus"
     },
     {
      "indent": 1,
      "marker": "•",
      "text": "nested"
     },
     {
      "indent": 2,
      "marker": "•",
      "text": "deeper"
     },
     {
      "indent": 1,
      "marker": "•",
      "text": "tabbed"
     },
     {
      "indent": 2,
      "marker": "1.",
      "text": "numbered inside"
     }
    ],
    "type": "list"
   }
  ],
  "input": "* star\n+ plus\n  - nested\n    - deeper\n\t- tabbed\n\t\t1. numbered inside"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "item"
     }
    ],
    "type": "list"
   },
   {
    "text": "not a continuation",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "spaced bullet"
     }
    ],
    "type": "list"
   },
   {
    "text": "-no space\n1.no space\n1) paren",
    "type": "paragraph"
   }
  ],
  "input": "- item\nnot a continuation\n - spaced bullet\n\n-no space\n1.no space\n1) paren"
 },
 {
  "blocks": [
   {
    "code": "func greet() {\n    print(\"hi\")\n}",
    "language": "swift",
    "type": "code"
   },
   {
    "text": "after",
    "type": "paragraph"
   }
  ],
  "input": "```swift\nfunc greet() {\n    print(\"hi\")\n}\n```\nafter"
 },
 {
  "blocks": [
   {
    "code": "no language",
    "language": "",
    "type": "code"
   }
  ],
  "input": "```\nno language\n```"
 },
 {
  "blocks": [
   {
    "code": "  indented fence",
    "language": "js",
    "type": "code"
   }
  ],
  "input": "   ``` js  \n  indented fence\n   ```\n"
 },
 {
  "blocks": [
   {
    "code": "never closed\n# not a heading\n- not a list",
    "language": "python",
    "type": "code"
   }
  ],
  "input": "```python\nnever closed\n# not a heading\n- not a list"
 },
 {
  "blocks": [
   {
    "text": "before",
    "type": "paragraph"
   },
   {
    "code": "",
    "language": "",
    "type": "code"
   },
   {
    "text": "after the empty block",
    "type": "paragraph"
   }
  ],
  "input": "before\n```\n```\nafter the empty block"
 },
 {
  "blocks": [
   {
    "rows": [
     [
      "Name",
      "Size"
     ],
     [
      "a.png",
      "12 KB"
     ],
     [
      "b",
      ""
     ]
    ],
    "type": "table"
   },
   {
    "text": "|only one bar",
    "type": "paragraph"
   },
   {
    "rows": [
     [
      "x",
      "y"
     ]
    ],
    "type": "table"
   }
  ],
  "input": "| Name | Size |\n| --- | :-: |\n| a.png | 12 KB |\n| b | |\n\n|only one bar\n| x | y"
 },
 {
  "blocks": [
   {
    "rows": [
     [
      "a",
      "b"
     ],
     [
      "1",
      "2",
      "3"
     ]
    ],
    "type": "table"
   },
   {
    "text": " trailing text",
    "type": "paragraph"
   }
  ],
  "input": "| a | b |\n|---|---|\n| 1 | 2 | 3 |\n trailing text"
 },
 {
  "blocks": [
   {
    "rows": [
     [
      "",
      "double"
     ],
     [
      "",
      ""
     ]
    ],
    "type": "table"
   }
  ],
  "input": "|| double |\n| - | - |\n|  |  |"
 },
 {
  "blocks": [
   {
    "text": "quoted line\nsecond\nthird",
    "type": "quote"
   },
   {
    "text": "again",
    "type": "quote"
   },
   {
    "text": "not quoted",
    "type": "paragraph"
   }
  ],
  "input": "> quoted line\n> second\n>third\n\n> again\nnot quoted"
 },
 {
  "blocks": [
   {
    "text": "- a list in a quote\n\n# heading in quote",
    "type": "quote"
   }
  ],
  "input": "> - a list in a quote\n>\n> # heading in quote"
 },
 {
  "blocks": [
   {
    "text": "Paragraph",
    "type": "paragraph"
   },
   {
    "level": 1,
    "text": "Heading right after",
    "type": "heading"
   },
   {
    "text": "Paragraph two",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "list right after"
     }
    ],
    "type": "list"
   },
   {
    "text": "Para three",
    "type": "paragraph"
   },
   {
    "text": "quote",
    "type": "quote"
   },
   {
    "text": "Para four",
    "type": "paragraph"
   },
   {
    "rows": [
     [
      "a",
      "b"
     ]
    ],
    "type": "table"
   },
   {
    "text": "Para five",
    "type": "paragraph"
   }
  ],
  "input": "Paragraph\n# Heading right after\nParagraph two\n- list right after\nPara three\n> quote\nPara four\n| a | b |\nPara five"
 },
 {
  "blocks": [
   {
    "text": "leading blank lines",
    "type": "paragraph"
   }
  ],
  "input": "\n\n\nleading blank lines\n\n\n"
 },
 {
  "blocks": [],
  "input": ""
 },
 {
  "blocks": [],
  "input": "   \n\t\n"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "a"
     }
    ],
    "type": "list"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "b after a blank"
     }
    ],
    "type": "list"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "1.",
      "text": "c"
     }
    ],
    "type": "list"
   }
  ],
  "input": "- a\n\n- b after a blank\n\n\n1. c"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "1.",
      "text": "one continuation"
     }
    ],
    "type": "list"
   },
   {
    "text": "\tcontinued with a tab",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "2.",
      "text": "two"
     }
    ],
    "type": "list"
   }
  ],
  "input": "1. one\n   continuation\n\tcontinued with a tab\n2. two"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "٣.",
      "text": "arabic digits"
     },
     {
      "indent": 0,
      "marker": "１２.",
      "text": "full width"
     },
     {
      "indent": 0,
      "marker": "12.",
      "text": "plain"
     }
    ],
    "type": "list"
   }
  ],
  "input": "٣. arabic digits\n１２. full width\n12. plain"
 },
 {
  "blocks": [
   {
    "text": "Line with trailing spaces   \n  leading spaces kept\nlast",
    "type": "paragraph"
   }
  ],
  "input": "Line with trailing spaces   \n  leading spaces kept\nlast"
 },
 {
  "blocks": [
   {
    "text": "- ",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": " two spaces"
     }
    ],
    "type": "list"
   },
   {
    "text": "*   ",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "x"
     }
    ],
    "type": "list"
   }
  ],
  "input": "- \n-  two spaces\n*   \n+ x"
 },
 {
  "blocks": [
   {
    "level": 4,
    "text": "Deep",
    "type": "heading"
   },
   {
    "level": 5,
    "text": "Five",
    "type": "heading"
   },
   {
    "level": 6,
    "text": "Six",
    "type": "heading"
   }
  ],
  "input": "#### Deep\n##### Five\n###### Six"
 },
 {
  "blocks": [
   {
    "text": "a | b",
    "type": "paragraph"
   },
   {
    "rows": [
     [
      "c",
      "d"
     ]
    ],
    "type": "table"
   }
  ],
  "input": "a | b\n|-|-|\n| c | d |"
 },
 {
  "blocks": [
   {
    "rows": [
     [
      "a"
     ],
     [
      "b"
     ]
    ],
    "type": "table"
   }
  ],
  "input": "| a |\n| - |\n| b |"
 },
 {
  "blocks": [
   {
    "text": "text\r\nwith\r\ncarriage returns\r\n\r",
    "type": "paragraph"
   },
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "item\r"
     }
    ],
    "type": "list"
   }
  ],
  "input": "text\r\nwith\r\ncarriage returns\r\n\r\n- item\r\n"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "[link](a.md) and `code`"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "**bold** item"
     }
    ],
    "type": "list"
   }
  ],
  "input": "- [link](a.md) and `code`\n- **bold** item"
 },
 {
  "blocks": [
   {
    "type": "rule"
   },
   {
    "text": "**bold start** of a paragraph",
    "type": "paragraph"
   },
   {
    "type": "rule"
   },
   {
    "type": "rule"
   }
  ],
  "input": "***\n**bold start** of a paragraph\n*** \n ___ "
 },
 {
  "blocks": [
   {
    "text": "-- not a rule",
    "type": "paragraph"
   },
   {
    "type": "rule"
   },
   {
    "text": "---x",
    "type": "paragraph"
   }
  ],
  "input": "-- not a rule\n--- \n---x"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "•",
      "text": "nbsp before bullet"
     }
    ],
    "type": "list"
   },
   {
    "level": 1,
    "text": "ideographic space",
    "type": "heading"
   }
  ],
  "input": " - nbsp before bullet\n　# ideographic space"
 },
 {
  "blocks": [
   {
    "text": "\n\nspaced",
    "type": "quote"
   }
  ],
  "input": ">\n> \n>   spaced"
 },
 {
  "blocks": [
   {
    "code": "inline fence line",
    "language": "a```",
    "type": "code"
   }
  ],
  "input": "```a```\ninline fence line\n```"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 0,
      "marker": "1.",
      "text": "a"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "b"
     },
     {
      "indent": 0,
      "marker": "•",
      "text": "c"
     },
     {
      "indent": 0,
      "marker": "2.",
      "text": "d"
     }
    ],
    "type": "list"
   }
  ],
  "input": "1. a\n- b\n* c\n2. d"
 },
 {
  "blocks": [
   {
    "rows": [
     {
      "indent": 1,
      "marker": "•",
      "text": "indent one"
     },
     {
      "indent": 1,
      "marker": "•",
      "text": "indent one and a half"
     },
     {
      "indent": 2,
      "marker": "•",
      "text": "indent two"
     },
     {
      "indent": 2,
      "marker": "•",
      "text": "two and a half"
     }
    ],
    "type": "list"
   }
  ],
  "input": "  - indent one\n   - indent one and a half\n    - indent two\n     - two and a half"
 }
];
