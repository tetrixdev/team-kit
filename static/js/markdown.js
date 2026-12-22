// The small markdown reader used by the chat, the drawer and the popups.
// Classic scripts that share one global scope, loaded in order by orgchart.html.
// A table row's cells: split on | outside `code`, \| is a literal pipe; outer pipes optional.
function mdCells(line) {
  const t = line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1"), cells = [];
  let cur = "", tick = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\" && t[i + 1] === "|") { cur += "|"; i++; continue; }
    if (c === "`") tick = !tick;
    if (c === "|" && !tick) { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}
const MD_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
// A small markdown reader: paragraphs, line breaks, headings, lists, code, bold, links, tables.
function md(src) {
  const out = [], code = [];
  let s = String(src ?? "").trimEnd().replace(/```[^\n]*\n([\s\S]*?)```/g, (_, c) => `\u0000${code.push(c) - 1}\u0000`);
  const inline = x => esc(x)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  const blocks = s.split(/\n{2,}/);
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi], ls = block.split("\n");
    const item = l => /^\s*([-*]|\d+\.)\s+/.test(l), li0 = ls.findIndex(item);
    if (li0 > 0 && !ls.slice(0, li0).some(l => l.includes("|")) && ls.slice(li0).every(l => item(l) || /^\s{2,}\S/.test(l))) {
      blocks.splice(bi + 1, 0, ls.slice(li0).join("\n")); blocks[bi] = ls.slice(0, li0).join("\n"); bi--; continue;  // "Text:" right above a list
    }
    if (/^\u0000\d+\u0000$/.test(block.trim())) { out.push(`<pre><code>${esc(code[+block.trim().slice(1, -1)])}</code></pre>`); continue; }
    if (item(ls[0]) && ls.every(l => item(l) || /^\s{2,}\S/.test(l))) {  // indented text with no item above it is a paragraph
      // Bullets and numbers each make their own list: a "1." right after bullets starts a numbered list.
      const lists = [];
      for (const l of ls) {
        const m = l.match(/^\s*([-*]|\d+\.)\s+/);
        if (!m) { const it = lists.at(-1).items; it[it.length - 1] += " " + l.trim(); continue; }
        const tag = /\d/.test(m[1]) ? "ol" : "ul";
        if (lists.at(-1)?.tag !== tag) lists.push({ tag, items: [], start: parseInt(m[1]) || 1 });
        lists.at(-1).items.push(l.slice(m[0].length));
      }
      for (const { tag, items, start } of lists) out.push(`<${tag}${start > 1 ? ` start="${start}"` : ""}>${items.map(x => `<li>${inline(x)}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (/^#{1,6}\s/.test(ls[0]) && ls.length > 1) { blocks.splice(bi, 1, ls[0], ls.slice(1).join("\n")); bi--; continue; }  // a heading right above its text
    if (/^#{1,6}\s/.test(ls[0])) { out.push(`<h4>${inline(ls[0].replace(/^#+\s*/, ""))}</h4>`); continue; }
    // GitHub tables: a row with pipes, then a separator row (---, :--, --:, :-:), then rows; text around them stays text.
    const ti = ls.findIndex((l, i) => l.includes("|") && MD_SEP.test(ls[i + 1] || "") && ls[i + 1].includes("-") && (ls[i + 1].includes("|") || l.trim().startsWith("|")));
    if (ti >= 0) {
      if (ti) out.push(`<p>${ls.slice(0, ti).map(inline).join("<br>")}</p>`);
      const head = mdCells(ls[ti]), al = mdCells(ls[ti + 1]).map(c => /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : "");
      let j = ti + 2; const rows = [];
      while (j < ls.length && ls[j].includes("|") && ls[j].trim()) rows.push(mdCells(ls[j++]));
      const cell = (tag, x, k) => `<${tag}${al[k] ? ` style="text-align:${al[k]}"` : ""}>${inline(x ?? "")}</${tag}>`;
      out.push(`<div class="tbl"><table><thead><tr>${head.map((h, k) => cell("th", h, k)).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => cell("td", r[k], k)).join("")}</tr>`).join("")}</tbody></table></div>`);
      if (j < ls.length) blocks.splice(bi + 1, 0, ls.slice(j).join("\n"));  // text right under the table
      continue;
    }
    out.push(`<p>${ls.map(inline).join("<br>")}</p>`);
  }
  return out.join("").replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${esc(code[+i])}</code></pre>`);
}

