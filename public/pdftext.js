// Turns a PDF into plain text that keeps its rows and columns. Used by the page and by the evals.
export async function pdfToText(pdf) {
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const { items } = await (await pdf.getPage(p)).getTextContent();
    const rows = [];
    for (const it of items) {
      if (!it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) rows.push((row = { y, cells: [] }));
      row.cells.push({ x, end: x + it.width, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    pages.push(rows.map((r) => {
      let out = '', end = null;
      for (const c of r.cells.sort((a, b) => a.x - b.x)) {
        out += (end === null ? '' : c.x - end > 8 ? '   ' : c.x - end > 1 ? ' ' : '') + c.s;
        end = c.end;
      }
      return out.trim();
    }).join('\n'));
  }
  return pages.join('\n\n').trim();
}
