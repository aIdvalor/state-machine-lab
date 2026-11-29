#!/usr/bin/env python3
"""Hand-made failures-grid chart: SVG (wide + narrow) and a 1600px PNG. Numbers come from the lab's pinned scenarios."""
from pathlib import Path
from html import escape

# Pinned in tests/scenarios.test.ts. Money in whole dollars (cents / 100).
STORIES = [
    ("Duplicate webhooks", "$84"),
    ("Events out of order", "stuck"),
    ("Timeout, then retry", "$42"),
    ("Settlement webhook never arrives", "stuck"),
    ("Partial capture, full refund", "$40"),
    ("Refund races a chargeback", "$100"),
    ("Stale webhook after refund", "$100"),
    ("Two agents, one order", "$40"),
]
TITLE = "A simple order system loses money in 6 of 8 real failures. The guarded one loses none."
FOOT = "Guarded held across 2,400 shuffled named stories, 1,500 random order stories, and 3,000 random composed stories. Naive broke on 1,019 of 1,500 random stories."
SOURCE = "Source: this lab's 8 scripted failure stories and property tests. Simulated data."
ALT = (
    "A comparison grid of eight order-failure stories. Rows are a simple order system and a guarded one. "
    "The simple system loses $84 on duplicate webhooks, $42 on a timeout then retry, $40 on a partial capture, "
    "$100 when a refund races a chargeback, $100 on a stale webhook after a refund, and $40 when two agents refund the same order. "
    "It gets stuck when events arrive out of order, and when a settlement webhook never arrives. "
    "The guarded system is correct in all eight. "
    "Property tests: the guarded system held its rules across 2,400 shuffled named stories, 1,500 random order stories, "
    "and 3,000 random composed stories. The simple system broke a rule on 1,019 of 1,500 random stories."
)
INK, MUTED, LINE, SOFT, PAPER, ACCENT = "#27272a", "#52525b", "#d4d4d8", "#f4f4f5", "#ffffff", "#9b1c1c"
FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"


def tspan_lines(lines, x, y, size, leading, fill, weight="400", anchor="start"):
    # First tspan at y; subsequent with dy.
    out = []
    for i, line in enumerate(lines):
        dy = 0 if i == 0 else leading
        attr = f'x="{x}" y="{y}"' if i == 0 else f'x="{x}" dy="{dy}"'
        out.append(f'<tspan {attr}>{escape(line, quote=False)}</tspan>')
    return (
        f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" '
        f'fill="{fill}" text-anchor="{anchor}">{"".join(out)}</text>'
    )


def wrap(text, max_chars):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if len(t) <= max_chars:
            cur = t
        else:
            if cur:
                lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def grid(stories, *, width, margin, label_w, title_size, title_lead, head_size, val_size, row_h, head_h, foot_size, title_wrap):
    inner = width - 2 * margin
    col_w = (inner - label_w) / len(stories)
    title_lines = wrap(TITLE, title_wrap)
    title_h = margin + len(title_lines) * title_lead + 8
    table_top = title_h + 8
    table_h = head_h + 2 * row_h
    foot_y = table_top + table_h + 28
    # footer may wrap
    foot_lines = wrap(FOOT, max(40, int(inner / (foot_size * 0.52))))
    src_y = foot_y + len(foot_lines) * (foot_size + 4) + 14
    height = src_y + foot_size + margin

    parts = [f'<rect width="{width}" height="{height}" fill="{PAPER}"/>']
    parts.append(tspan_lines(title_lines, margin, margin + title_size, title_size, title_lead, INK, "700"))

    # header band
    x0, y0 = margin, table_top
    parts.append(f'<rect x="{x0}" y="{y0}" width="{inner}" height="{head_h}" fill="{SOFT}"/>')
    parts.append(f'<rect x="{x0}" y="{y0 + head_h}" width="{inner}" height="{row_h * 2}" fill="{PAPER}"/>')
    # outer + inner lines
    parts.append(f'<rect x="{x0}" y="{y0}" width="{inner}" height="{table_h}" fill="none" stroke="{LINE}" stroke-width="1"/>')
    parts.append(f'<line x1="{x0}" y1="{y0 + head_h}" x2="{x0 + inner}" y2="{y0 + head_h}" stroke="{LINE}" stroke-width="1"/>')
    parts.append(f'<line x1="{x0}" y1="{y0 + head_h + row_h}" x2="{x0 + inner}" y2="{y0 + head_h + row_h}" stroke="{LINE}" stroke-width="1"/>')
    parts.append(f'<line x1="{x0 + label_w}" y1="{y0}" x2="{x0 + label_w}" y2="{y0 + table_h}" stroke="{LINE}" stroke-width="1"/>')

    # row labels
    parts.append(tspan_lines(["Naive"], x0 + 12, y0 + head_h + row_h / 2 + 5, head_size, head_size, INK, "700"))
    parts.append(tspan_lines(["Guarded"], x0 + 12, y0 + head_h + row_h + row_h / 2 + 5, head_size, head_size, INK, "700"))

    for i, (name, naive) in enumerate(stories):
        cx = x0 + label_w + i * col_w
        if i:
            parts.append(f'<line x1="{cx}" y1="{y0}" x2="{cx}" y2="{y0 + table_h}" stroke="{LINE}" stroke-width="1"/>')
        mid = cx + col_w / 2
        # header: wrap to column
        max_ch = max(8, int(col_w / (head_size * 0.58)))
        hlines = wrap(name, max_ch)
        # vertical center in header
        hlead = head_size + 4
        hy = y0 + (head_h - (len(hlines) - 1) * hlead) / 2 + head_size - 4
        parts.append(tspan_lines(hlines, mid, hy, head_size, hlead, MUTED, "600", "middle"))
        # naive value
        ny = y0 + head_h + row_h / 2 + val_size * 0.35
        parts.append(tspan_lines([naive], mid, ny, val_size, val_size, ACCENT, "700", "middle"))
        gy = y0 + head_h + row_h + row_h / 2 + val_size * 0.32
        parts.append(tspan_lines(["correct"], mid, gy, val_size * 0.72, val_size, MUTED, "600", "middle"))

    parts.append(tspan_lines(foot_lines, margin, foot_y, foot_size, foot_size + 4, MUTED, "400"))
    parts.append(tspan_lines([SOURCE], margin, src_y, foot_size, foot_size, MUTED, "400"))
    return width, height, "\n".join(parts)


def svg_doc(width, height, body, id_):
    return f'''<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" id="{id_}" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="{id_}-title {id_}-desc">
<title id="{id_}-title">{escape(TITLE, quote=False)}</title>
<desc id="{id_}-desc">{escape(ALT, quote=False)}</desc>
{body}
</svg>
'''


def main():
    root = Path(__file__).resolve().parents[1]
    docs, site = root / "docs", root / "site"

    w, h, body = grid(
        STORIES, width=1600, margin=48, label_w=150,
        title_size=36, title_lead=44, head_size=15, val_size=28, row_h=76, head_h=86,
        foot_size=16, title_wrap=70,
    )
    wide = svg_doc(w, h, body, "failures-grid")
    (docs / "failures-grid.svg").write_text(wide)
    (site / "failures-grid.svg").write_text(wide)

    # Narrow: two stacked bands of 4 stories, still simple/guarded as rows.
    nw, bodies = 390, []
    y_off = 0
    # We'll compose a taller SVG by rendering each band into its own coordinate system via a group translate.
    # Build each band as if y starts at 0, then wrap in <g transform>.
    # Easier: one grid function can't stack; build two 4-col tables with a shared title and footer.

    def band(stories, width, start_y, **kw):
        # temporarily use grid then we only want the table part — do it manually here
        return grid(stories, width=width, **kw)

    # Custom narrow composition
    margin, label_w = 16, 70
    title_size, title_lead, head_size, val_size, row_h, head_h, foot_size = 20, 25, 11, 16, 44, 64, 11
    title_lines = wrap(TITLE, 28)
    parts = []
    width = 390
    # We'll compute height as we go by calling a helper that returns table height.

    def table_block(stories, y):
        inner = width - 2 * margin
        col_w = (inner - label_w) / len(stories)
        table_h = head_h + 2 * row_h
        x0 = margin
        chunks = [f'<rect x="{x0}" y="{y}" width="{inner}" height="{head_h}" fill="{SOFT}"/>']
        chunks.append(f'<rect x="{x0}" y="{y}" width="{inner}" height="{table_h}" fill="none" stroke="{LINE}" stroke-width="1"/>')
        chunks.append(f'<line x1="{x0}" y1="{y + head_h}" x2="{x0 + inner}" y2="{y + head_h}" stroke="{LINE}" stroke-width="1"/>')
        chunks.append(f'<line x1="{x0}" y1="{y + head_h + row_h}" x2="{x0 + inner}" y2="{y + head_h + row_h}" stroke="{LINE}" stroke-width="1"/>')
        chunks.append(f'<line x1="{x0 + label_w}" y1="{y}" x2="{x0 + label_w}" y2="{y + table_h}" stroke="{LINE}" stroke-width="1"/>')
        chunks.append(tspan_lines(["Naive"], x0 + 6, y + head_h + row_h / 2 + 4, head_size, head_size, INK, "700"))
        chunks.append(tspan_lines(["Guarded"], x0 + 6, y + head_h + row_h + row_h / 2 + 4, head_size, head_size, INK, "700"))
        for i, (name, naive) in enumerate(stories):
            cx = x0 + label_w + i * col_w
            if i:
                chunks.append(f'<line x1="{cx}" y1="{y}" x2="{cx}" y2="{y + table_h}" stroke="{LINE}" stroke-width="1"/>')
            mid = cx + col_w / 2
            hlines = wrap(name, max(7, int(col_w / (head_size * 0.55))))
            hlead = head_size + 3
            hy = y + (head_h - (len(hlines) - 1) * hlead) / 2 + head_size - 3
            chunks.append(tspan_lines(hlines, mid, hy, head_size, hlead, MUTED, "600", "middle"))
            ny = y + head_h + row_h / 2 + val_size * 0.35
            chunks.append(tspan_lines([naive], mid, ny, val_size, val_size, ACCENT, "700", "middle"))
            gy = y + head_h + row_h + row_h / 2 + val_size * 0.35
            chunks.append(tspan_lines(["correct"], mid, gy, val_size * 0.8, val_size, MUTED, "600", "middle"))
        return table_h, "\n".join(chunks)

    y = margin + title_size
    parts.append(f'<rect width="{width}" height="2000" fill="{PAPER}"/>')  # trimmed later
    parts.append(tspan_lines(title_lines, margin, y, title_size, title_lead, INK, "700"))
    y += (len(title_lines) - 1) * title_lead + 18
    h1, b1 = table_block(STORIES[:4], y)
    parts.append(b1)
    y += h1 + 16
    h2, b2 = table_block(STORIES[4:], y)
    parts.append(b2)
    y += h2 + 20
    foot_lines = wrap(FOOT, 48)
    parts.append(tspan_lines(foot_lines, margin, y, foot_size, foot_size + 3, MUTED, "400"))
    y += len(foot_lines) * (foot_size + 3) + 12
    parts.append(tspan_lines(wrap(SOURCE, 48), margin, y, foot_size, foot_size + 3, MUTED, "400"))
    y += foot_size + margin
    # fix background height
    parts[0] = f'<rect width="{width}" height="{y}" fill="{PAPER}"/>'
    narrow = svg_doc(width, y, "\n".join(parts), "failures-grid-narrow")
    (docs / "failures-grid-narrow.svg").write_text(narrow)
    (site / "failures-grid-narrow.svg").write_text(narrow)
    print(f"wide {w}x{h}, narrow {width}x{y}")
    print("ALT:", ALT)


if __name__ == "__main__":
    main()
