import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DataTable } from "../app/components/ui/Table";

const out = renderToStaticMarkup(h(DataTable<{ n: string; c: number }>, {
  caption: "Stages", rowKey: (r) => r.n, rows: [{ n: "draft", c: 3 }, { n: "route", c: 4 }],
  columns: [{ id: "n", header: "Stage", rowHeader: true, cell: (r) => r.n }, { id: "c", header: "Count", numeric: true, cell: (r) => r.c }],
}));
const css = fs.readFileSync(path.resolve(__dirname, "..", "app", "globals.css"), "utf8");

describe("DataTable", () => {
  it("right-aligns a numeric column in its header and every cell, and leaves text columns alone", () => {
    expect(out.match(/<th[^>]*scope="col"[^>]*class="r"/g)).toHaveLength(1);
    expect(out.match(/<td class="r">/g)).toHaveLength(2);
    expect(out).toMatch(/<th scope="row">draft<\/th>/);
  });
  it("draws the row rule on the row, so it spans every column", () => {
    expect(css).toMatch(/\.tbl tbody tr\s*\{[^}]*border-bottom:\s*1px solid var\(--border\)/);
    expect(css).not.toMatch(/\.tbl[^{]*first-child[^{]*\{[^}]*border-bottom/);
    expect(css).toMatch(/\.tbl \.r[^{]*\{[^}]*text-align:\s*right[^}]*tabular-nums/);
  });
});
