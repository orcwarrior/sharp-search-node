/**
 * Port of tests/test.py::Markdown — the HTML -> Markdown renderer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pageText } from "../../src/fetch/markdown.js";
import { charsetOf } from "../../src/fetch/charset.js";

test("content after </html> and in templates, undeclared UTF-8", () => {
  const body = Buffer.from(
    "<html><body><main><p>Post</p></main></body></html><template><p>A reply, sent after the page ✓</p></template>",
    "utf8",
  );
  const charset = charsetOf(null, body);
  const [, text] = pageText(body, "https://site.test/", charset);
  assert.ok(text.includes("A reply, sent after the page ✓"));
});

test("templates with only text are dropped", () => {
  const body = Buffer.from('<html><body><p>Docs</p><template id="config">{"theme": "dark", "name": "Docs"}</template></body></html>', "utf8");
  const [, text] = pageText(body, "https://site.test/", "utf-8");
  assert.equal(text, "Docs");
});

test("React streamed content", () => {
  const body = Buffer.from(
    '<html><body><main><h1>Post</h1><!--$?--><template id="B:0"></template><p>Loading</p><!--/$--></main><div hidden id="S:0"><p>A reply</p></div><script>$RC("B:0","S:0")</script></body></html>',
    "utf8",
  );
  const [, text] = pageText(body, "https://site.test/", "utf-8");
  assert.equal(text.replace(/\n\n/g, " / "), "# Post / A reply");
});

test("links", () => {
  const body = Buffer.concat([
    Buffer.from('<html><body><p><a href="#details">Details</a> of this page, <a href="/other#top">another page</a> and <a href="/ad?t=', "utf8"),
    Buffer.from("x".repeat(600), "utf8"),
    Buffer.from('">an ad</a></p></body></html>', "utf8"),
  ]);
  const [, text] = pageText(body, "https://site.test/page", "utf-8");
  assert.equal(text, "Details of this page, [another page](https://site.test/other#top) and an ad");
});

test("elements", () => {
  const body = Buffer.from(
    "<html><title>T</title><nav>Menu</nav><h2>Steps</h2><ul><li>One</li><li>Two</li></ul><table><tr><td>a</td><td>b</td></tr></table><pre>x  = 1\n  y</pre><footer>Legal</footer></html>",
    "utf8",
  );
  const result = pageText(body, "https://site.test/", "utf-8");
  assert.equal(result[0], "T");
  assert.equal(result[1], "## Steps\n\n- One\n- Two\n\n| a | b\n\n```\nx  = 1\n  y\n```");
});

test("table row is one line", () => {
  const body = Buffer.from(
    '<html><body><table><tr><th><p>Name</p></th><th>Size<br>(MB)</th></tr><tr><td></td><td> </td></tr><tr><td><ul><li>a</li><li>b</li></ul></td><td><a href="/x">1</a></td></tr></table></body></html>',
    "utf8",
  );
  const [, text] = pageText(body, "https://site.test/", "utf-8");
  assert.equal(text, "| Name | Size (MB)\n| - a - b | [1](https://site.test/x)");
});

test("table that lays out a page is blocks", () => {
  const text = "word ".repeat(300);
  const body = Buffer.concat([
    Buffer.from("<html><body><table><tr><td>Menu</td><td><table><tr><td>a</td><td>b</td></tr></table></td></tr><tr><td>1<br>2</td><td><pre>x  = 1\n  y</pre></td></tr><tr><td><p>", "utf8"),
    Buffer.from(text, "utf8"),
    Buffer.from("</p><p>End</p></td></tr></table></body></html>", "utf8"),
  ]);
  const [, out] = pageText(body, "https://site.test/", "utf-8");
  assert.equal(out, `Menu\n\n| a | b\n\n1\n2\n\n\`\`\`\nx  = 1\n  y\n\`\`\`\n\n${text.trim()}\n\nEnd`);
});

test("form content is kept", () => {
  const body = Buffer.from(
    '<html><body>Shop<form><h1>Board</h1><label>Price <b>10</b></label><input value="1"><select><option>IT</option></select><textarea>Note</textarea><button>Buy</button></form></body></html>',
    "utf8",
  );
  const [, text] = pageText(body, "https://site.test/", "utf-8");
  assert.equal(text, "Shop\n\n# Board\n\nPrice 10");
});
