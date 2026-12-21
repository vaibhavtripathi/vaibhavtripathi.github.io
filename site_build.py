#!/usr/bin/env python3
"""
site_build.py — turns content/ into the static writing pages.

    content/posts.json            manifest (order within a type = numbering)
    content/essays/<slug>.md      essay bodies (Markdown)
    content/snippets/<slug>.md    snippet bodies (Markdown)
    content/book/<slug>.md        book chapter bodies (Markdown)

Outputs (overwritten on every build):
    writing/<slug>.html           essays
    writing/snippets/<slug>.html  snippets
    writing/book/<slug>.html      book chapters (printed hardbound layout)
    writing/index.html            list of everything
    index.html                    only the region between <!-- writings:start/end -->

Run `python3 site_build.py` to rebuild everything, or let admin_server.py call
it on every save. No third-party dependencies.
"""
import html
import json
import os
import re
import sys
from datetime import date

ROOT = os.path.dirname(os.path.abspath(__file__))
CONTENT = os.path.join(ROOT, "content")
MANIFEST = os.path.join(CONTENT, "posts.json")

HOME_ESSAYS = 2     # how many essays the Writings tile shows
HOME_SNIPPETS = 3   # how many snippets the Writings tile shows
HOME_CHAPTERS = 2   # how many pinned book chapters the Writings tile shows (if pinned)

TYPES = {
    "essay":   {"dir": "essays",   "out": "writing",          "root": "../",    "label": "Essay",        "index_anchor": ""},
    "snippet": {"dir": "snippets", "out": "writing/snippets", "root": "../../", "label": "Snippet",      "index_anchor": "#snippets"},
    "chapter": {"dir": "book",     "out": "writing/book",     "root": "../../", "label": "Book chapter", "index_anchor": "#book"},
}

FONTS = (
    '<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700'
    '&family=Libre+Baskerville:ital,wght@0,400;0,700;1,400'
    '&family=Libre+Bodoni:ital,wght@0,600..700;1,600..700'
    '&family=Newsreader:ital,opsz,wght@0,6..72,400..700;1,6..72,400..700'
    '&display=swap" rel="stylesheet" />'
)


# ----------------------------------------------------------------------------
# Manifest
# ----------------------------------------------------------------------------
def load_manifest():
    if not os.path.exists(MANIFEST):
        return {"posts": []}
    with open(MANIFEST, encoding="utf-8") as f:
        return json.load(f)


def save_manifest(m):
    os.makedirs(CONTENT, exist_ok=True)
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(m, f, indent=2, ensure_ascii=False)
        f.write("\n")


def md_path(post):
    return os.path.join(CONTENT, TYPES[post["type"]]["dir"], post["slug"] + ".md")


def html_path(post):
    return os.path.join(ROOT, TYPES[post["type"]]["out"], post["slug"] + ".html")


def href_from_home(post):
    ext = str(post.get("external_url") or "").strip()
    if ext:
        return ext
    custom = str(post.get("url") or "").strip()
    if custom:
        return custom
    return f'{TYPES[post["type"]]["out"]}/{post["slug"]}.html'


def external_info(post):
    """Return (url, label) if post points to an external URL, else (None, None)."""
    url = str(post.get("external_url") or "").strip()
    if not url:
        return None, None
    label = str(post.get("external_label") or "").strip()
    if not label:
        low = url.lower()
        if "substack.com" in low:
            label = "Substack"
        elif "medium.com" in low:
            label = "Medium"
        else:
            m = re.match(r"^https?://(?:www\.)?([^/]+)", low)
            label = m.group(1) if m else "external link"
    return url, label


def post_tags(post):
    raw = post.get("tags") or []
    if isinstance(raw, str):
        raw = [t.strip() for t in raw.split(",")]
    return [str(t).strip() for t in raw if str(t).strip()]


def link_attrs(post, local_href):
    url, _ = external_info(post)
    if url:
        return f'href="{html.escape(url, quote=True)}" target="_blank" rel="noopener noreferrer"'
    return f'href="{html.escape(local_href, quote=True)}"'


def ext_note_html(post):
    url, label = external_info(post)
    if not url:
        return ""
    return f' <span class="ext-note">(opens in {html.escape(label)} &#x2197;)</span>'


def read_body(post):
    p = md_path(post)
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            return f.read()
    return ""


def write_body(post, body):
    p = md_path(post)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(body)


def by_type(m, t):
    return [p for p in m["posts"] if p["type"] == t]


def slugify(title):
    s = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    return s or "untitled"


# ----------------------------------------------------------------------------
# Markdown (small, dependency-free). Supports: headings, paragraphs, **bold**,
# *em*, _em_, `code`, ``` fences, [links](url), ![images](src), > quotes,
# - / 1. lists, --- rules, "--" -> em dash, raw HTML lines pass through.
# ----------------------------------------------------------------------------
def md_inline(s):
    s = html.escape(s, quote=False)
    out = []
    for part in re.split(r"(`[^`]+`)", s):
        if len(part) > 2 and part.startswith("`") and part.endswith("`"):
            out.append("<code>" + part[1:-1] + "</code>")
            continue
        part = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", r'<img src="\2" alt="\1" loading="lazy" />', part)
        part = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", r'<a href="\2">\1</a>', part)
        part = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", part)
        part = re.sub(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)", r"<em>\1</em>", part)
        part = re.sub(r"(?<![A-Za-z0-9])_(?!\s)(.+?)(?<!\s)_(?![A-Za-z0-9])", r"<em>\1</em>", part)
        part = part.replace("--", "&mdash;")
        out.append(part)
    return "".join(out)


def md_to_html(src, hard_breaks=False):
    lines = src.replace("\r\n", "\n").split("\n")
    out, para, i = [], [], 0
    blank_run = 0

    def emit_extra_blanks():
        nonlocal blank_run
        if hard_breaks and blank_run > 1:
            for _ in range(blank_run - 1):
                out.append('<p class="sn-blank" aria-hidden="true">&nbsp;</p>')
        blank_run = 0

    def flush():
        if para:
            emit_extra_blanks()
            if hard_breaks:
                content = "<br />\n".join(md_inline(l.strip()) for l in para)
            else:
                content = md_inline(" ".join(l.strip() for l in para))
            out.append("<p>" + content + "</p>")
            para.clear()

    while i < len(lines):
        line = lines[i]
        if not line.strip():
            flush()
            if hard_breaks and out and out[-1] != "<hr />":
                blank_run += 1
            i += 1
            continue
        if line.startswith("```"):
            flush(); emit_extra_blanks(); lang = line[3:].strip(); buf = []; i += 1
            while i < len(lines) and not lines[i].startswith("```"):
                buf.append(lines[i]); i += 1
            i += 1
            cls = f' class="language-{html.escape(lang)}"' if lang else ""
            out.append(f"<pre><code{cls}>{html.escape(chr(10).join(buf))}</code></pre>")
            continue
        m = re.match(r"^(#{1,6})\s+(.*)$", line)
        if m:
            flush(); emit_extra_blanks(); level = min(len(m.group(1)) + 1, 4)  # '#' -> h2 (h1 is the title)
            out.append(f"<h{level}>{md_inline(m.group(2).strip())}</h{level}>"); i += 1; continue
        if re.match(r"^(-{3,}|\*{3,}|_{3,})\s*$", line):
            flush(); blank_run = 0; out.append("<hr />"); i += 1; continue
        if line.startswith(">"):
            flush(); emit_extra_blanks(); buf = []
            while i < len(lines) and lines[i].startswith(">"):
                buf.append(lines[i][1:].lstrip()); i += 1
            out.append("<blockquote>" + md_to_html("\n".join(buf), hard_breaks=hard_breaks) + "</blockquote>"); continue
        m = re.match(r"^\s*([-*+]|\d+\.)\s+(.*)$", line)
        if m:
            flush(); emit_extra_blanks(); ordered = m.group(1)[0].isdigit(); items = []
            pat = r"^\s*\d+\.\s+(.*)$" if ordered else r"^\s*[-*+]\s+(.*)$"
            while i < len(lines):
                mm = re.match(pat, lines[i])
                if mm:
                    items.append(mm.group(1)); i += 1
                elif items and lines[i].startswith("  ") and lines[i].strip():
                    items[-1] += " " + lines[i].strip(); i += 1
                else:
                    break
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(f"<li>{md_inline(it)}</li>" for it in items) + f"</{tag}>"); continue
        if line.lstrip().startswith("<"):
            flush(); emit_extra_blanks(); out.append(line); i += 1; continue
        para.append(line); i += 1
    flush()
    return "\n".join(out)


# ----------------------------------------------------------------------------
# Templates
# ----------------------------------------------------------------------------
def shell(root, title, description, main_html, extra_head="", extra_scripts="", body_class="", section_label="Writing", folio_right=""):
    bcls = f' class="{body_class}"' if body_class else ""
    head_extra = f"\n  {extra_head}" if extra_head else ""
    scripts_extra = f"\n  {extra_scripts}" if extra_scripts else ""
    sec_html = html.escape(section_label)
    right_html = html.escape(folio_right) if folio_right else "Essays · Book Chapters · Snippets"
    return f'''<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{html.escape(title)} — Vaibhav Tripathi</title>
  <meta name="description" content="{html.escape(description, quote=True)}" />
  <meta name="theme-color" content="#ebe7dd" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  {FONTS}
  <link rel="stylesheet" href="{root}style.css" />
  <link rel="stylesheet" href="{root}post.css" />{head_extra}
</head>
<body{bcls}>
  <header class="site-header">
    <nav class="nav">
      <div class="nav-left">
        <a href="{root}">&larr; Front Page</a>
        <span>&middot;</span>
        <span class="nav-sec">{sec_html}</span>
      </div>
      <a href="{root}" class="brand">Vaibhav Tripathi</a>
      <ul class="nav-links">
        <li><a href="{root}personal/">Personal</a></li>
        <li><a href="{root}writing/" aria-current="page">Writing</a></li>
        <li><a href="{root}projects/">Projects</a></li>
      </ul>
    </nav>
    <div class="np-dateline">
      <span class="np-edition-bar"><span>SECTION B &middot; {sec_html.upper()}</span></span>
      <span class="np-edition-bar"><span id="npDate">ONLINE EDITION</span></span>
      <span class="np-edition-bar"><span>{right_html}</span></span>
    </div>
  </header>

  <main>
{main_html}
  </main>

  <footer class="site-footer">
    <p>&copy; <span id="year"></span> Vaibhav Tripathi.</p>
  </footer>

  <script>
    const __now = new Date();
    document.getElementById('year').textContent = __now.getFullYear();
    const __d = document.getElementById('npDate');
    if (__d) __d.textContent = __now.toLocaleDateString('en-US', {{ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }}).toUpperCase();
  </script>{scripts_extra}
</body>
</html>
'''


def chapter_parts(post):
    return (
        str(post.get("chapter") or "").strip(),
        str(post.get("section") or "").strip(),
        str(post.get("subsection") or "").strip(),
        str(post.get("topic") or "").strip(),
    )


def chapter_full_title(post):
    parts = [p for p in chapter_parts(post) if p]
    return " · ".join(parts) if parts else str(post.get("title") or "Untitled").strip()


def chapter_primary_title(post):
    ch, sec, sub, topic = chapter_parts(post)
    return topic or sub or sec or ch or str(post.get("title") or "Untitled").strip()


def title_html(post):
    if post.get("title_html"):
        return post["title_html"]
    if post.get("type") == "chapter":
        return html.escape(chapter_primary_title(post))
    return html.escape(post["title"])


def nice_date(iso):
    try:
        d = date.fromisoformat(iso)
        return d.strftime("%-d %b %Y")
    except Exception:
        return ""


def nav_cell(post, cls, label, root=""):
    if post is None:
        return (f'<span class="{cls}">\n          <p class="label">{label}</p>\n'
                f'          <h3 class="serif" style="color: var(--muted)">&mdash;</h3>\n        </span>')
    custom = str(post.get("url") or "").strip()
    local_href = (root + custom) if custom else f'{post["slug"]}.html'
    attrs = link_attrs(post, local_href)
    return (f'<a class="{cls}" {attrs}>\n          <p class="label">{label}</p>\n'
            f'          <h3 class="serif">{html.escape(post["title"])}{ext_note_html(post)}</h3>\n        </a>')


def render_chapter(post, num, prev_post, next_post, body_md, root=None):
    t = TYPES["chapter"]
    root = t["root"] if root is None else root
    ch, sec, sub, topic = chapter_parts(post)
    ch_num = str(post.get("chapter_num") or "").strip()
    book_title = str(post.get("book_title") or "").strip()
    draft = post.get("status", "draft") != "published"
    date_nice = nice_date(post.get("date", "")) if not draft else ""

    primary_plain = chapter_primary_title(post)
    primary_html = post.get("title_html") or html.escape(primary_plain)

    # Build chapter -> section -> subsection -> topic opener block
    opener_parts = []
    eyebrow = f"Chapter {html.escape(ch_num)}" if ch_num else "Chapter"
    opener_parts.append(f'          <p class="co-eyebrow">{eyebrow}</p>')
    if ch and (sec or sub or topic):
        opener_parts.append(f'          <p class="co-chapter">{html.escape(ch)}</p>')
        opener_parts.append('          <div class="co-divider" aria-hidden="true"><span>❖</span></div>')
    if sec and (sub or topic):
        opener_parts.append(f'          <p class="co-section">{html.escape(sec)}</p>')
    if sub and topic:
        opener_parts.append(f'          <p class="co-subsection">{html.escape(sub)}</p>')
    opener_parts.append(f'          <h1 class="co-title">{primary_html}</h1>')
    opener_parts.append('          <div class="co-fleuron" aria-hidden="true"><span>✦</span></div>')
    if post.get("lede"):
        opener_parts.append(f'          <p class="co-epigraph">{md_inline(post["lede"])}</p>')
    opener_html = "\n".join(opener_parts)

    body = md_to_html(body_md).strip()
    if not body:
        body = '<p class="book-manuscript-empty">This chapter is currently being written. Turn back soon for printed pages.</p>'

    back_href = "../#book" if root == t["root"] else f"{root}writing/#book"
    prev_href = f'{prev_post["slug"]}.html' if prev_post else ""
    prev_title = chapter_primary_title(prev_post) if prev_post else ""
    next_href = f'{next_post["slug"]}.html' if next_post else ""
    next_title = chapter_primary_title(next_post) if next_post else ""

    attrs = " ".join([
        f'data-slug="{html.escape(post["slug"], quote=True)}"',
        f'data-chapter="{html.escape(ch or primary_plain, quote=True)}"',
        f'data-chapter-num="{html.escape(ch_num, quote=True)}"',
        f'data-section="{html.escape(sec, quote=True)}"',
        f'data-subsection="{html.escape(sub, quote=True)}"',
        f'data-topic="{html.escape(topic, quote=True)}"',
        f'data-book-title="{html.escape(book_title, quote=True)}"',
        f'data-status="{"draft" if draft else "published"}"',
        f'data-date-nice="{html.escape(date_nice, quote=True)}"',
        f'data-prev-href="{html.escape(prev_href, quote=True)}"',
        f'data-prev-title="{html.escape(prev_title, quote=True)}"',
        f'data-next-href="{html.escape(next_href, quote=True)}"',
        f'data-next-title="{html.escape(next_title, quote=True)}"',
        f'data-back-href="{html.escape(back_href, quote=True)}"',
    ])

    main_html = f'''    <div class="book-stage" id="bookStage" {attrs}>
      <div class="book-cover" id="bookCover">
        <button type="button" class="book-ribbon" id="bookRibbon" aria-label="Bookmark this page" title="Bookmark this page"></button>
        <div class="book-edge book-edge-left" aria-hidden="true"></div>
        <div class="book-spread" id="bookSpread" aria-live="polite"></div>
        <div class="book-edge book-edge-right" aria-hidden="true"></div>
      </div>

      <div class="book-controls" role="region" aria-label="Book reading controls">
        <div class="bk-ctrl-group bk-nav-only">
          <button type="button" class="bk-btn" id="bkPrev" aria-label="Previous page">&larr; Prev</button>
          <span class="bk-page-status" id="bkStatus">Page 1</span>
          <input type="range" class="bk-scrubber" id="bkScrub" min="0" max="0" value="0" aria-label="Turn to page" />
          <button type="button" class="bk-btn" id="bkNext" aria-label="Next page">Next &rarr;</button>
        </div>
        <div class="bk-ctrl-group">
          <button type="button" class="bk-btn is-on" id="bkModeBook" title="Two-page hardbound book spread">Book</button>
          <button type="button" class="bk-btn" id="bkModeScroll" title="Continuous printed folio scroll">Scroll</button>
          <span class="bk-sep" aria-hidden="true"></span>
          <button type="button" class="bk-btn" id="bkSizeDown" aria-label="Smaller text" title="Smaller text">A&minus;</button>
          <button type="button" class="bk-btn" id="bkSizeUp" aria-label="Larger text" title="Larger text">A+</button>
          <span class="bk-sep" aria-hidden="true"></span>
          <span class="bk-swatches" role="group" aria-label="Paper tone">
            <button type="button" class="bk-swatch is-on" data-theme="paper" aria-label="Ivory cotton paper" title="Paper"></button>
            <button type="button" class="bk-swatch" data-theme="sepia" aria-label="Warm sepia paper" title="Sepia"></button>
            <button type="button" class="bk-swatch" data-theme="night" aria-label="Night lamplight" title="Night"></button>
          </span>
          <span class="bk-sep" aria-hidden="true"></span>
          <button type="button" class="bk-btn" id="bkBookmark" title="Toggle ribbon bookmark">Bookmark</button>
        </div>
      </div>

      <article class="book-source book-page-body" id="bookSource">
        <header class="chapter-opener">
{opener_html}
        </header>
        <div class="book-raw-body">
{body}
        </div>
        <noscript>
          <p class="post-back"><a class="btn btn-text" href="{back_href}">All chapters</a></p>
        </noscript>
      </article>
    </div>'''

    page_title = f"{primary_plain} — {ch}" if ch and ch != primary_plain else primary_plain
    desc = post.get("lede") or f"{chapter_full_title(post)} — a book chapter by Vaibhav Tripathi."
    extra_head = f'<link rel="stylesheet" href="{root}book.css" />'
    extra_scripts = f'<script src="{root}book.js" defer></script>'
    return shell(root, page_title, desc, main_html, extra_head=extra_head, extra_scripts=extra_scripts, body_class="is-book", section_label="Books", folio_right=ch or "Book Manuscript")


def render_snippet(post, num, prev_post, next_post, body_md, root=None):
    t = TYPES["snippet"]
    root = t["root"] if root is None else root
    draft = post.get("status", "draft") != "published"
    date_nice = nice_date(post.get("date", "")) if not draft else ""

    body = md_to_html(body_md, hard_breaks=True).strip()

    lede = f'\n        <p class="lede sn-src-lede">{md_inline(post["lede"])}</p>' if post.get("lede") else ""
    back_href = "../#snippets" if root == t["root"] else f"{root}writing/#snippets"

    def sibling_href(sib):
        if not sib:
            return ""
        ext = str(sib.get("external_url") or "").strip()
        if ext:
            return ext
        custom = str(sib.get("url") or "").strip()
        if custom:
            return root + custom
        return f'{sib["slug"]}.html'

    prev_href = sibling_href(prev_post)
    prev_title = prev_post["title"] if prev_post else ""
    next_href = sibling_href(next_post)
    next_title = next_post["title"] if next_post else ""

    attrs = " ".join([
        f'data-slug="{html.escape(post["slug"], quote=True)}"',
        f'data-title="{html.escape(post["title"], quote=True)}"',
        f'data-date-nice="{html.escape(date_nice, quote=True)}"',
        f'data-prev-href="{html.escape(prev_href, quote=True)}"',
        f'data-prev-title="{html.escape(prev_title, quote=True)}"',
        f'data-next-href="{html.escape(next_href, quote=True)}"',
        f'data-next-title="{html.escape(next_title, quote=True)}"',
        f'data-back-href="{html.escape(back_href, quote=True)}"',
    ])

    prev_bar = f'<a href="{html.escape(prev_href, quote=True)}">&larr; Prev</a>' if prev_href else ""
    next_bar = f'<a href="{html.escape(next_href, quote=True)}">Next &rarr;</a>' if next_href else ""

    main_html = f'''    <div class="sn-stage" id="snStage" {attrs}>
      <div class="sn-deck-wrap">
        <div class="sn-progress" id="snProgress" role="tablist" aria-label="Snippet frames"></div>
        <div class="sn-viewport" role="region" aria-roledescription="carousel" aria-label="{html.escape(post["title"], quote=True)}">
          <div class="sn-counter-pill" id="snCounter" aria-live="polite"></div>
          <div class="sn-track" id="snTrack"></div>
        </div>
        <button type="button" class="sn-arrow sn-arrow-prev" id="snPrev" aria-label="Previous frame">&lsaquo;</button>
        <button type="button" class="sn-arrow sn-arrow-next" id="snNext" aria-label="Next frame">&rsaquo;</button>
      </div>

      <div class="sn-dots-bar" id="snDots" aria-label="Frame indicators"></div>

      <div class="sn-meta-bar">
        <div class="sn-meta-links">
          {prev_bar}
          <a href="{back_href}">All snippets</a>
          {next_bar}
        </div>
        <button type="button" class="sn-mode-btn" id="snModeToggle">Read all</button>
      </div>

      <article class="post post-snippet sn-source" id="snSource">
        <h1 class="serif sn-src-title">{title_html(post)}</h1>{lede}
        <hr />
        <div class="post-body sn-src-body">
{body}
        </div>
        <div class="sn-sig sn-source-sig">
          <span class="sn-sig-kind">SNIPPET</span>
          <span class="sn-sig-url">vaibhavtripathi.github.io</span>
        </div>

        <nav class="post-nav" aria-label="More snippets">
          {nav_cell(prev_post, "", "Previous", root)}
          {nav_cell(next_post, "next", "Next", root)}
        </nav>
        <p class="post-back"><a class="btn btn-text" href="{back_href}">All snippets</a></p>
      </article>
    </div>'''

    desc = post.get("lede") or "A snippet by Vaibhav Tripathi."
    extra_head = f'<link rel="stylesheet" href="{root}snippet.css" />'
    extra_scripts = f'<script src="{root}snippet.js" defer></script>'
    return shell(root, post["title"], desc, main_html, extra_head=extra_head, extra_scripts=extra_scripts, body_class="is-snippet", section_label="Snippets", folio_right="Brief Dispatch")


def render_nyt_rail(m, root, exclude_slug="", box_title="Section Guide", box_copy=""):
    """Build the NYT right-hand marginalia rail matching the approved Article mock."""
    essays = by_type(m, "essay")
    snippets = by_type(m, "snippet")
    chapters = by_type(m, "chapter")

    items = []
    for idx, p in enumerate(essays, 1):
        if p["slug"] == exclude_slug:
            continue
        href = p.get("external_url") or (root + href_from_home(p))
        attrs = link_attrs(p, href)
        items.append(
            f'            <li><a {attrs}><span class="nyt-rail-kicker">Essay &middot; {idx:02d}</span>'
            f'<strong>{html.escape(p["title"])}</strong></a></li>'
        )
    for p in snippets[:2]:
        if p["slug"] == exclude_slug:
            continue
        href = root + href_from_home(p)
        items.append(
            f'            <li class="is-italic"><a href="{html.escape(href, quote=True)}">'
            f'<span class="nyt-rail-kicker">Snippet &middot; &sect;</span>'
            f'<strong>{html.escape(p["title"])}</strong></a></li>'
        )

    book_html = ""
    if chapters:
        ch_p = chapters[0]
        parts = [x for x in chapter_parts(ch_p) if x]
        lead = " &rsaquo; ".join(html.escape(x) for x in parts[:-1])
        tail = html.escape(parts[-1]) if parts else html.escape(ch_p["title"])
        ch_href = root + href_from_home(ch_p)
        lead_prefix = f"<em>{lead} &rsaquo;</em> " if lead else ""
        book_html = f'''
          <div class="nyt-rail-book">
            <h3 class="nyt-rail-head">From the Book</h3>
            <a href="{html.escape(ch_href, quote=True)}">{lead_prefix}<strong>{tail}</strong></a>
          </div>'''

    supplements_html = f'''
          <div class="nyt-rail-book">
            <h3 class="nyt-rail-head">Sunday Supplements</h3>
            <ul class="nyt-rail-list">
              <li><a href="{root}personal/"><span class="nyt-rail-kicker">Magazine &middot; Section 6</span><strong>Personal Notebook</strong></a></li>
              <li><a href="{root}projects/why-am-i-writing-a-book.html"><span class="nyt-rail-kicker">Book Review &middot; Section 7</span><strong>Why am I writing a book?</strong></a></li>
            </ul>
          </div>'''

    box_html = (
        f'''          <div class="nyt-rail-box">
            <div class="nyt-rail-box-title">{html.escape(box_title)}</div>
            <p>{box_copy}</p>
          </div>'''
        if box_copy
        else ""
    )

    also_html = (
        f'''          <div>
            <h3 class="nyt-rail-head">Also in Writing</h3>
            <ul class="nyt-rail-list">
{chr(10).join(items[:4])}
            </ul>
          </div>'''
        if items
        else ""
    )

    return f'''        <aside class="nyt-right-rail" aria-label="Companion dispatches">
{box_html}
{also_html}{book_html}{supplements_html}
        </aside>'''


def render_post(post, num, prev_post, next_post, body_md, root=None, manifest=None):
    if post["type"] == "chapter":
        return render_chapter(post, num, prev_post, next_post, body_md, root=root)
    if post["type"] == "snippet":
        return render_snippet(post, num, prev_post, next_post, body_md, root=root)
    t = TYPES[post["type"]]
    root = t["root"] if root is None else root
    m = manifest or load_manifest()
    draft = post.get("status", "draft") != "published"

    meta = [f'<span class="kind">Essay</span>', f'<span class="num">No. {num:02d}</span>']
    if draft:
        meta.append('<span class="draft">Draft</span>')

    body = md_to_html(body_md).strip()
    is_empty = not body
    if is_empty:
        body = '<p class="placeholder">This essay is still being written. Check back soon.</p>'

    words = len(re.findall(r"\S+", body_md or ""))
    mins = max(1, round(words / 220)) if words else 0

    lede = f'\n        <p class="lede">{md_inline(post["lede"])}</p>' if post.get("lede") else ""
    tags = post_tags(post)
    tags_html = (
        '\n        <div class="post-tags">'
        + "".join(f'<span class="post-tag">{html.escape(tg)}</span>' for tg in tags)
        + "</div>"
        if tags
        else ""
    )
    back_href = "./" if root == t["root"] else f'{root}writing/'

    byline_bits = ['<span>By <strong>Vaibhav Tripathi</strong></span>']
    if not draft and post.get("date"):
        byline_bits.append(f'<span>{nice_date(post["date"])}</span>')
    if mins:
        byline_bits.append(f'<span>{mins} min read</span>')
    col_toggle = (
        '<span class="nyt-col-toggle" id="colToggle" aria-label="Column layout">'
        '<button type="button" data-cols="2" class="is-on">2-Col</button>'
        '<button type="button" data-cols="1">1-Col</button></span>'
        if not is_empty
        else ""
    )
    byline_html = '<span>&middot;</span>'.join(byline_bits) + col_toggle

    rail_copy = f'Essay No. {num:02d} from the Writing section &mdash; part of an ongoing inquiry into technology, craft, and the world of humans.'
    rail_html = render_nyt_rail(m, root, exclude_slug=post["slug"], box_title="About This Essay", box_copy=rail_copy)
    body_cls = "post-body" if is_empty else "post-body is-2col"

    article = f'''    <article class="post">
      <div class="post-opener">
        <p class="post-meta">{"".join(meta)}</p>
        <h1 class="serif">{title_html(post)}</h1>{lede}
        <div class="post-byline">{byline_html}</div>{tags_html}
      </div>

      <div class="nyt-article-grid">
        <div class="{body_cls}" id="articleBody">
{body}
        </div>
{rail_html}
      </div>

      <nav class="post-nav" aria-label="More essays">
        {nav_cell(prev_post, "", "Previous")}
        {nav_cell(next_post, "next", "Next")}
      </nav>
      <p class="post-back"><a class="btn btn-text" href="{back_href}">All writing</a></p>
    </article>'''

    col_script = '''<script>
    (() => {
      const box = document.getElementById('colToggle');
      const body = document.getElementById('articleBody');
      if (!box || !body) return;
      box.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-cols]');
        if (!b) return;
        const two = b.dataset.cols === '2';
        body.classList.toggle('is-2col', two);
        box.querySelectorAll('button').forEach(btn => btn.classList.toggle('is-on', btn === b));
      });
    })();
  </script>''' if not is_empty else ""

    desc = post.get("lede") or "An essay by Vaibhav Tripathi."
    return shell(root, post["title"], desc, article, extra_scripts=col_script, section_label="Essays", folio_right=f"Essay No. {num:02d}")


def render_book_toc(chapters):
    """Group book chapters into Chapter -> Section -> Subsection -> Topic printed TOC."""
    if not chapters:
        return ""
    grouped = []
    ch_map = {}
    for p in chapters:
        ch, sec, sub, topic = chapter_parts(p)
        ch_key = ch or p["title"]
        ch_num = str(p.get("chapter_num") or "").strip()
        if ch_key not in ch_map:
            entry = {"chapter": ch_key, "chapter_num": ch_num, "sections": [], "sec_map": {}}
            ch_map[ch_key] = entry
            grouped.append(entry)
        entry = ch_map[ch_key]
        if ch_num and not entry["chapter_num"]:
            entry["chapter_num"] = ch_num
        if sec not in entry["sec_map"]:
            s_entry = {"section": sec, "subgroups": [], "sub_map": {}}
            entry["sec_map"][sec] = s_entry
            entry["sections"].append(s_entry)
        s_entry = entry["sec_map"][sec]
        # Only create a nested Subsection heading when a 4th level (topic) is present
        sub_key = sub if topic else ""
        if sub_key not in s_entry["sub_map"]:
            sub_entry = {"subsection": sub_key, "items": []}
            s_entry["sub_map"][sub_key] = sub_entry
            s_entry["subgroups"].append(sub_entry)
        s_entry["sub_map"][sub_key]["items"].append(p)

    blocks = []
    for ci, ch_grp in enumerate(grouped, 1):
        num_label = html.escape(ch_grp["chapter_num"]) if ch_grp["chapter_num"] else f"{ci:02d}"
        sec_blocks = []
        for s_grp in ch_grp["sections"]:
            sub_blocks = []
            for sub_grp in s_grp["subgroups"]:
                items_html = []
                for p in sub_grp["items"]:
                    _, sec, sub, topic = chapter_parts(p)
                    label = topic or sub or sec or chapter_primary_title(p)
                    href = "book/" + p["slug"] + ".html"
                    if p.get("status") != "published":
                        tail = '<span class="draft">Draft</span>'
                    else:
                        d = nice_date(p.get("date", ""))
                        tail = f'<span class="toc-date">{d}</span>' if d else ""
                    items_html.append(
                        f'''                <li>
                  <a href="{href}">
                    <span class="toc-sub">{html.escape(label)}</span>
                    <span class="toc-dots" aria-hidden="true"></span>
                    {tail}
                  </a>
                </li>'''
                    )
                if sub_grp["subsection"]:
                    sub_blocks.append(
                        f'''            <div class="book-toc-subsection">
              <h5 class="book-toc-sub-title">{html.escape(sub_grp["subsection"])}</h5>
              <ol class="book-toc-items">
{chr(10).join(items_html)}
              </ol>
            </div>'''
                    )
                else:
                    sub_blocks.append(
                        f'''            <ol class="book-toc-items">
{chr(10).join(items_html)}
            </ol>'''
                    )
            sec_heading = f'\n            <h4 class="book-toc-sec-title">{html.escape(s_grp["section"])}</h4>' if s_grp["section"] else ""
            sec_blocks.append(
                f'''          <div class="book-toc-section">{sec_heading}
{chr(10).join(sub_blocks)}
          </div>'''
            )
        blocks.append(
            f'''        <div class="book-toc-chapter">
          <div class="book-toc-ch-head">
            <span class="book-toc-ch-num">{num_label}</span>
            <h3 class="book-toc-ch-title">{html.escape(ch_grp["chapter"])}</h3>
          </div>
{chr(10).join(sec_blocks)}
        </div>'''
        )

    return f'''      <div class="book-toc">
{chr(10).join(blocks)}
      </div>'''


def render_index(m):
    def rows(posts, snippet):
        out = []
        for i, p in enumerate(posts, 1):
            num = "&sect;" if snippet else f"{i:02d}"
            custom = str(p.get("url") or "").strip()
            local_href = ("../" + custom) if custom else (("snippets/" if snippet else "") + p["slug"] + ".html")
            attrs = link_attrs(p, local_href)
            if snippet:
                tail = ""
            elif p.get("status") != "published":
                tail = '\n            <span class="draft">Draft</span>'
            else:
                d = nice_date(p.get("date", ""))
                tail = f'\n            <span class="row-date">{d}</span>' if d else ""
            tags = post_tags(p) if not snippet else []
            tags_html = (
                '\n              <span class="post-tags">'
                + "".join(f'<span class="post-tag">{html.escape(tg)}</span>' for tg in tags)
                + "</span>"
                if tags
                else ""
            )
            title_block = (
                f'''<span class="post-row-main">
              <h2 class="serif">{html.escape(p["title"])}{ext_note_html(p)}</h2>{tags_html}
            </span>'''
                if not snippet
                else f'<h2 class="serif">{html.escape(p["title"])}{ext_note_html(p)}</h2>'
            )
            out.append(f'''        <li>
          <a {attrs}>
            <span class="num">{num}</span>
            {title_block}{tail}
          </a>
        </li>''')
        return "\n".join(out)

    essays, chapters, snippets = by_type(m, "essay"), by_type(m, "chapter"), by_type(m, "snippet")
    essays_body = (
        f'''      <ol class="post-index post-index-essays">
{rows(essays, False)}
      </ol>'''
        if essays
        else '      <p class="tab-empty">No essays yet.</p>'
    )
    book_body = render_book_toc(chapters) if chapters else '      <p class="tab-empty">No book chapters yet.</p>'
    snippets_body = (
        f'''      <ol class="post-index post-index-snippets">
{rows(snippets, True)}
      </ol>'''
        if snippets
        else '      <p class="tab-empty">No snippets yet.</p>'
    )

    rail_html = render_nyt_rail(
        m,
        "../",
        box_title="About Section B",
        box_copy="Long-form essays, chapters from a book in progress, and brief newsprint clippings by Vaibhav Tripathi.",
    )
    main = f'''    <section class="post post-index-page">
      <div class="post-opener">
        <p class="post-meta">Writing Index</p>
        <h1 class="serif">Essays, chapters &amp; <em>snippets</em>.</h1>
      </div>

      <div class="nyt-article-grid">
        <div>
          <div class="writing-tabs" role="tablist" aria-label="Writing categories">
            <button type="button" class="writing-tab" role="tab" id="tab-essays" data-tab="essays" aria-controls="panel-essays" aria-selected="true">
              <span>Essays</span><span class="tab-count">{len(essays):02d}</span>
            </button>
            <button type="button" class="writing-tab" role="tab" id="tab-book" data-tab="book" aria-controls="panel-book" aria-selected="false" tabindex="-1">
              <span>Book chapters</span><span class="tab-count">{len(chapters):02d}</span>
            </button>
            <button type="button" class="writing-tab" role="tab" id="tab-snippets" data-tab="snippets" aria-controls="panel-snippets" aria-selected="false" tabindex="-1">
              <span>Snippets</span><span class="tab-count">{len(snippets):02d}</span>
            </button>
          </div>

          <div class="tab-panel" role="tabpanel" id="panel-essays" aria-labelledby="tab-essays" data-panel="essays">
            <p class="tab-desc">Long-form thoughts and essays.</p>
{essays_body}
          </div>

          <div class="tab-panel" role="tabpanel" id="panel-book" aria-labelledby="tab-book" data-panel="book" hidden>
            <p class="tab-desc">Chapters &amp; passages, formatted like printed book pages.</p>
{book_body}
          </div>

          <div class="tab-panel" role="tabpanel" id="panel-snippets" aria-labelledby="tab-snippets" data-panel="snippets" hidden>
            <p class="tab-desc">Bite-sized pieces, printed as newsprint clipping cards.</p>
{snippets_body}
          </div>
        </div>
{rail_html}
      </div>
    </section>'''

    tabs_script = '''<script>
    (() => {
      const tabs = [...document.querySelectorAll('.writing-tab')];
      const panels = [...document.querySelectorAll('.tab-panel')];
      const valid = new Set(tabs.map(t => t.dataset.tab));

      function activate(name, pushHash) {
        const key = valid.has(name) ? name : 'essays';
        tabs.forEach(t => {
          const on = t.dataset.tab === key;
          t.setAttribute('aria-selected', on ? 'true' : 'false');
          t.tabIndex = on ? 0 : -1;
        });
        panels.forEach(p => { p.hidden = p.dataset.panel !== key; });
        if (pushHash) history.replaceState(null, '', key === 'essays' ? location.pathname : '#' + key);
      }

      tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => activate(tab.dataset.tab, true));
        tab.addEventListener('keydown', (e) => {
          let next = null;
          if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
          else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = tabs.length - 1;
          if (next != null) {
            e.preventDefault();
            tabs[next].focus();
            activate(tabs[next].dataset.tab, true);
          }
        });
      });

      function fromHash() {
        let h = (location.hash || '').replace(/^#/, '');
        if (h === 'chapters') h = 'book';
        activate(valid.has(h) ? h : 'essays', false);
      }
      window.addEventListener('hashchange', fromHash);
      fromHash();
    })();
  </script>'''

    return shell(
        "../",
        "Writing",
        "Essays, book chapters, and snippets by Vaibhav Tripathi.",
        main,
        extra_head='<link rel="stylesheet" href="../book.css" />\n  <noscript><style>.tab-panel[hidden]{display:block!important;}</style></noscript>',
        extra_scripts=tabs_script,
    )


def home_picks(posts, limit):
    """Pinned first (manifest order), then newest published, then newest drafts."""
    pinned = [p for p in posts if p.get("pinned")]
    rest = [p for p in posts if not p.get("pinned")]
    rest.sort(key=lambda p: (p.get("status") == "published", p.get("date", "")), reverse=True)
    return (pinned + rest)[:limit]


def render_home_lists(m):
    essays = home_picks(by_type(m, "essay"), HOME_ESSAYS)
    snippets = home_picks(by_type(m, "snippet"), HOME_SNIPPETS)
    pinned_chapters = [p for p in by_type(m, "chapter") if p.get("pinned")][:HOME_CHAPTERS]
    all_essays = by_type(m, "essay")
    def essay_home_row(p):
        attrs = link_attrs(p, href_from_home(p))
        tags = post_tags(p)
        tags_html = (
            '\n                <span class="blog-tags">'
            + "".join(f"<span>{html.escape(tg)}</span>" for tg in tags)
            + "</span>"
            if tags
            else ""
        )
        return f'''          <li>
            <a {attrs}>
              <span class="num">{all_essays.index(p) + 1:02d}</span>
              <span class="blog-item-body">
                <h3 class="serif">{html.escape(p["title"])}{ext_note_html(p)}</h3>{tags_html}
              </span>
            </a>
          </li>'''

    e_rows = "\n".join(essay_home_row(p) for p in essays)
    s_rows = "\n".join(
        f'          <li><a href="{href_from_home(p)}"><span class="num">&sect;</span>'
        f'<h3 class="serif">{html.escape(p["title"])}</h3></a></li>' for p in snippets)
    book_section = ""
    if pinned_chapters:
        c_rows = "\n".join(
            f'          <li><a href="{href_from_home(p)}"><span class="num">&#10022;</span>'
            f'<h3 class="serif">{html.escape(chapter_primary_title(p))}</h3></a></li>'
            for p in pinned_chapters)
        book_section = f'''

        <p class="sub-label">Book</p>
        <ol class="blog-list blog-chapters">
{c_rows}
        </ol>'''
    return f'''        <p class="sub-label">Essays</p>
        <ol class="blog-list blog-essays">
{e_rows}
        </ol>{book_section}

        <p class="sub-label">Snippets</p>
        <ol class="blog-list blog-snippets">
{s_rows}
        </ol>'''


def excerpt(post, body_md, limit=150):
    """Lede if set, else the first paragraph of the body as plain text."""
    if post.get("lede"):
        return post["lede"]
    for block in re.split(r"\n\s*\n", body_md.strip()):
        line = block.strip()
        if not line or line.startswith(("#", ">", "-", "*", "```", "<", "!", "1.")):
            continue
        text = re.sub(r"[*_`\[\]]|\(([^)]*)\)", "", line).replace("--", "—")
        text = re.sub(r"\s+", " ", text)
        return text if len(text) <= limit else text[:limit].rsplit(" ", 1)[0] + "…"
    return ""


def render_featured(m):
    post = next((p for p in m["posts"] if p.get("featured")), None)
    if not post:
        return ""
    t = TYPES[post["type"]]
    num = by_type(m, post["type"]).index(post) + 1
    blurb = excerpt(post, read_body(post)) or f"A {t['label'].lower()} about to be written."
    if post["type"] == "chapter":
        ch, sec, _, _ = chapter_parts(post)
        meta = f'<span>Book</span>'
        if ch:
            meta += f'<span>{html.escape(ch)}</span>'
        elif sec:
            meta += f'<span>{html.escape(sec)}</span>'
        else:
            meta += f'<span>Ch. {num:02d}</span>'
    elif post["type"] == "snippet":
        meta = f'<span>{t["label"]}</span>'
    else:
        meta = f'<span>{t["label"]}</span><span>No. {num:02d}</span>'
    if post.get("status") == "published" and post.get("date"):
        meta += f'<span>{nice_date(post["date"])}</span>'
    symbol = "&#10022;" if post["type"] == "chapter" else "&sect;"
    return f'''      <a class="tile proj t-p1 t-featured" {link_attrs(post, href_from_home(post))}>
        <span class="num">{symbol}</span>
        <div class="np-kicker">
          <span class="np-flag">Featured Dispatch</span>
        </div>
        <h3 class="serif">{title_html(post)}{ext_note_html(post)}</h3>
        <p>{html.escape(blurb)}</p>
        <div class="tags">{meta}</div>
      </a>'''


def replace_region(src, name, inner, indent):
    start, end = f"<!-- {name}:start -->", f"<!-- {name}:end -->"
    if start not in src or end not in src:
        return src, False
    a, b = src.index(start) + len(start), src.index(end)
    return src[:a] + "\n" + inner + ("\n" if inner else "") + indent + src[b:], True


# ----------------------------------------------------------------------------
# Build
# ----------------------------------------------------------------------------
def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def build(m=None, verbose=False):
    m = m or load_manifest()
    written = []
    for t in TYPES:
        posts = by_type(m, t)
        for i, p in enumerate(posts):
            if p.get("external_url"):
                continue
            if p.get("url"):
                # Keep a lightweight redirect stub at the old URL so old links still land cleanly
                target = TYPES[t]["root"] + p["url"]
                redirect_html = (
                    f'<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" />'
                    f'<meta http-equiv="refresh" content="0; url={html.escape(target, quote=True)}" />'
                    f'<title>{html.escape(p["title"])} — Vaibhav Tripathi</title>'
                    f'<script>location.replace({json.dumps(target)});</script></head>'
                    f'<body><p>Redirecting to <a href="{html.escape(target, quote=True)}">{html.escape(p["title"])}</a>…</p></body></html>\n'
                )
                write(html_path(p), redirect_html)
                written.append(html_path(p))
                continue
            prev_p = posts[i - 1] if i > 0 else None
            next_p = posts[i + 1] if i + 1 < len(posts) else None
            write(html_path(p), render_post(p, i + 1, prev_p, next_p, read_body(p), manifest=m))
            written.append(html_path(p))

    write(os.path.join(ROOT, "writing", "index.html"), render_index(m))
    written.append("writing/index.html")

    idx = os.path.join(ROOT, "index.html")
    with open(idx, encoding="utf-8") as f:
        src = f.read()
    src, ok1 = replace_region(src, "writings", render_home_lists(m), "        ")
    src, ok2 = replace_region(src, "featured", render_featured(m), "      ")
    if ok1 or ok2:
        write(idx, src)
        written.append("index.html")
    if verbose and not (ok1 and ok2):
        print("warning: index.html is missing writings/featured markers; home page partially updated")

    if verbose:
        for w in written:
            print("wrote", os.path.relpath(w, ROOT))
    return written


if __name__ == "__main__":
    build(verbose=True)
    sys.exit(0)
