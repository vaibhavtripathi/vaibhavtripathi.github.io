/* ==================================================================
   book.js — Printed hardbound book pagination & reading engine.
   Turns semantic chapter HTML (.book-source) into discrete printed
   pages with:
     - Two-page open spread (verso + recto) on wide viewports
     - Single printed page on narrow viewports / admin preview pane
     - Continuous printed folio scroll mode toggle
     - DOM-preserving paragraph splitting across page boundaries
       with orphan/widow protection, drop-cap preservation, and
       justified break lines
     - Keyboard, click-edge, corner-curl, and touch-swipe page turns
     - Persistent silk-ribbon bookmark, paper tone, and type size
================================================================== */
(() => {
  'use strict';

  const stage = document.getElementById('bookStage');
  const source = document.getElementById('bookSource');
  const spread = document.getElementById('bookSpread');
  const cover = document.getElementById('bookCover');
  const ribbon = document.getElementById('bookRibbon');
  if (!stage || !source || !spread) return;

  const meta = {
    slug: stage.dataset.slug || 'chapter',
    chapter: stage.dataset.chapter || '',
    chapterNum: stage.dataset.chapterNum || '',
    section: stage.dataset.section || '',
    subsection: stage.dataset.subsection || '',
    topic: stage.dataset.topic || '',
    bookTitle: stage.dataset.bookTitle || '',
    status: stage.dataset.status || 'draft',
    dateNice: stage.dataset.dateNice || '',
    prevHref: stage.dataset.prevHref || '',
    prevTitle: stage.dataset.prevTitle || '',
    nextHref: stage.dataset.nextHref || '',
    nextTitle: stage.dataset.nextTitle || '',
    backHref: stage.dataset.backHref || '../#book',
  };

  // Controls
  const ctrl = {
    prev: document.getElementById('bkPrev'),
    next: document.getElementById('bkNext'),
    status: document.getElementById('bkStatus'),
    scrub: document.getElementById('bkScrub'),
    modeBook: document.getElementById('bkModeBook'),
    modeScroll: document.getElementById('bkModeScroll'),
    sizeDown: document.getElementById('bkSizeDown'),
    sizeUp: document.getElementById('bkSizeUp'),
    swatches: [...document.querySelectorAll('.bk-swatch')],
    bookmarkBtn: document.getElementById('bkBookmark'),
  };

  const LS_PREF = 'vt-book-prefs:v1';
  const LS_MARK = 'vt-book-mark:' + meta.slug;
  const SS_PAGE = 'vt-book-pos:' + meta.slug;

  const SIZES = ['sm', 'md', 'lg'];
  const THEMES = ['paper', 'sepia', 'night'];

  let prefs = loadPrefs();
  let pages = [];          // array of { kind: 'opener'|'body', html: string, num: number }
  let spreads = [];        // array of { left, right } (spread mode) or { single } (single mode)
  let currentIndex = 0;    // index into spreads[]
  let currentPageNum = 1;  // 1-based page number currently being read
  let wordCount = 0;
  let lastLayoutKey = '';
  let turnTimer = null;
  let resizeTimer = null;

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(LS_PREF));
      if (p && typeof p === 'object') {
        return {
          theme: THEMES.includes(p.theme) ? p.theme : 'paper',
          size: SIZES.includes(p.size) ? p.size : 'md',
          mode: p.mode === 'scroll' ? 'scroll' : 'book',
        };
      }
    } catch (_) {}
    return { theme: 'paper', size: 'md', mode: 'book' };
  }

  function savePrefs() {
    try { localStorage.setItem(LS_PREF, JSON.stringify(prefs)); } catch (_) {}
  }

  function getBookmark() {
    try {
      const n = parseInt(localStorage.getItem(LS_MARK), 10);
      return Number.isFinite(n) && n >= 1 ? n : null;
    } catch (_) { return null; }
  }

  function setBookmark(pageNum) {
    try {
      if (pageNum == null) localStorage.removeItem(LS_MARK);
      else localStorage.setItem(LS_MARK, String(pageNum));
    } catch (_) {}
    syncBookmarkUI();
  }

  function saveSessionPage(pageNum) {
    try { sessionStorage.setItem(SS_PAGE, String(pageNum)); } catch (_) {}
  }

  function loadSessionPage() {
    try {
      const n = parseInt(sessionStorage.getItem(SS_PAGE), 10);
      return Number.isFinite(n) && n >= 1 ? n : 1;
    } catch (_) { return 1; }
  }

  function applyPrefsToDOM() {
    document.body.dataset.bookTheme = prefs.theme;
    document.body.dataset.bookSize = prefs.size;
    ctrl.swatches.forEach(s => s.classList.toggle('is-on', s.dataset.theme === prefs.theme));
    if (ctrl.modeBook) ctrl.modeBook.classList.toggle('is-on', prefs.mode === 'book');
    if (ctrl.modeScroll) ctrl.modeScroll.classList.toggle('is-on', prefs.mode === 'scroll');
    const si = SIZES.indexOf(prefs.size);
    if (ctrl.sizeDown) ctrl.sizeDown.disabled = si <= 0;
    if (ctrl.sizeUp) ctrl.sizeUp.disabled = si >= SIZES.length - 1;
  }

  function effectiveLayout() {
    if (prefs.mode === 'scroll') return 'scroll';
    return window.innerWidth >= 940 ? 'spread' : 'single';
  }

  // ------------------------------------------------------------------
  // DOM-safe word slicing for splitting paragraphs cleanly across pages
  // ------------------------------------------------------------------
  function tokenizeText(str) {
    // Splits into tokens where each word keeps its leading space so joining reproduces spacing.
    return str.match(/\s*\S+|\s+/g) || [];
  }

  function countWords(node) {
    let n = 0;
    const walk = (el) => {
      for (const ch of el.childNodes) {
        if (ch.nodeType === Node.TEXT_NODE) {
          const toks = tokenizeText(ch.nodeValue);
          for (const t of toks) if (t.trim()) n++;
        } else if (ch.nodeType === Node.ELEMENT_NODE) {
          walk(ch);
        }
      }
    };
    walk(node);
    return n;
  }

  function sliceParagraph(origP, startWord, endWord) {
    const out = document.createElement(origP.tagName);
    for (const attr of origP.attributes) out.setAttribute(attr.name, attr.value);
    let idx = 0;

    function cloneRange(src, dst) {
      let hasContent = false;
      for (const ch of src.childNodes) {
        if (ch.nodeType === Node.TEXT_NODE) {
          const toks = tokenizeText(ch.nodeValue);
          let buf = '';
          for (const t of toks) {
            if (!t.trim()) {
              if (idx > startWord && idx < endWord) buf += t;
              continue;
            }
            if (idx >= startWord && idx < endWord) {
              buf += (buf === '' && !hasContent) ? t.replace(/^\s+/, '') : t;
            }
            idx++;
          }
          if (buf) {
            dst.appendChild(document.createTextNode(buf));
            hasContent = true;
          }
        } else if (ch.nodeType === Node.ELEMENT_NODE) {
          const sub = document.createElement(ch.tagName);
          for (const a of ch.attributes) sub.setAttribute(a.name, a.value);
          if (cloneRange(ch, sub)) {
            dst.appendChild(sub);
            hasContent = true;
          }
        }
      }
      return hasContent;
    }

    cloneRange(origP, out);
    return out;
  }

  // ------------------------------------------------------------------
  // Measurement & Pagination Engine
  // ------------------------------------------------------------------
  function createMeasureBox(layout) {
    const host = document.createElement('div');
    host.className = 'book-measure-host';

    // Wrap in a matching .book-stage[data-book-layout] so every layout-specific
    // padding/typography rule matches the live page pixel-for-pixel.
    const wrap = document.createElement('div');
    wrap.className = 'book-stage';
    wrap.dataset.bookLayout = layout;

    const rect = spread.getBoundingClientRect();
    const pageW = layout === 'spread' ? Math.floor(rect.width / 2) : Math.floor(rect.width);
    const pageH = Math.floor(rect.height);

    const probePage = document.createElement('div');
    probePage.className = 'book-page' + (layout === 'spread' ? ' book-page-recto' : '');
    probePage.style.width = pageW + 'px';
    probePage.style.height = 'auto';
    probePage.style.minHeight = '0';

    const rh = document.createElement('div');
    rh.className = 'book-running-head';
    rh.textContent = 'M';

    const body = document.createElement('div');
    body.className = 'book-page-body';
    body.style.flex = 'none';
    body.style.height = 'auto';
    body.style.overflow = 'visible';

    const folio = document.createElement('div');
    folio.className = 'book-folio';
    folio.textContent = '1';

    probePage.append(rh, body, folio);
    wrap.appendChild(probePage);
    host.appendChild(wrap);
    document.body.appendChild(host);

    // Measure exact available inner height for .book-page-body
    const pStyle = getComputedStyle(probePage);
    const padY = parseFloat(pStyle.paddingTop) + parseFloat(pStyle.paddingBottom);
    const rhStyle = getComputedStyle(rh);
    const rhH = rh.offsetHeight + parseFloat(rhStyle.marginBottom);
    const folioStyle = getComputedStyle(folio);
    const folioH = folio.offsetHeight + parseFloat(folioStyle.paddingTop);
    // Reserve ~6px safety buffer against subpixel rounding / descenders
    const maxBodyH = Math.max(180, Math.floor(pageH - padY - rhH - folioH - 6));
    const lineH = parseFloat(getComputedStyle(body).lineHeight) || 26;

    return {
      host,
      body,
      maxBodyH,
      lineH,
      fits() {
        return Math.ceil(body.getBoundingClientRect().height) <= maxBodyH;
      },
      destroy() {
        host.remove();
      },
    };
  }

  function paginate(layout) {
    const openerEl = source.querySelector('.chapter-opener');
    const rawBody = source.querySelector('.book-raw-body');
    const blocks = rawBody ? [...rawBody.children].map(n => n.cloneNode(true)) : [];

    // Word count for frontispiece / metadata (exclude empty-draft placeholder)
    const isEmptyPlaceholder = blocks.length === 1 && blocks[0].classList.contains('book-manuscript-empty');
    const textOnly = !isEmptyPlaceholder && rawBody ? (rawBody.textContent || '').trim() : '';
    wordCount = textOnly ? (textOnly.match(/\S+/g) || []).length : 0;

    // Identify the first prose paragraph for classic drop cap
    const firstPara = blocks.find(el => el.tagName === 'P' && !el.classList.contains('book-manuscript-empty'));
    if (firstPara) firstPara.classList.add('book-first-para');

    if (layout === 'scroll') {
      // Single continuous archival sheet (or multi-page printed sheets if long?
      // Rendering the actual paginated sheets stacked in scroll mode gives true
      // printed-page feel even while scrolling!)
      // Let's paginate using single-page dimensions so Scroll mode shows genuine
      // numbered printed pages stacked vertically!
      return paginateIntoPages('single', openerEl, blocks);
    }
    return paginateIntoPages(layout, openerEl, blocks);
  }

  function paginateIntoPages(measureLayout, openerEl, inputBlocks) {
    // Temporarily ensure spread has measurable dimensions for single/spread
    const prevLayout = stage.dataset.bookLayout;
    stage.dataset.bookLayout = measureLayout;
    const m = createMeasureBox(measureLayout);

    const built = [];
    const queue = [...inputBlocks];
    let pageIdx = 0;

    function startPage() {
      m.body.innerHTML = '';
      if (pageIdx === 0 && openerEl) {
        m.body.appendChild(openerEl.cloneNode(true));
      }
    }

    function commitPage() {
      built.push({
        kind: pageIdx === 0 ? 'opener' : 'body',
        num: pageIdx + 1,
        html: m.body.innerHTML,
      });
      pageIdx++;
    }

    function isPageOnlyOpener() {
      return pageIdx === 0 && m.body.children.length === (openerEl ? 1 : 0);
    }

    function isPageEmpty() {
      return m.body.children.length === 0;
    }

    startPage();
    let guard = 0;

    while (queue.length > 0 && guard < 600) {
      guard++;
      const block = queue.shift();

      // Test adding the whole block
      m.body.appendChild(block);

      if (m.fits()) {
        // Heading / scene break orphan check: never leave h2/h3/h4/hr alone at page bottom
        const isHeading = /^(H2|H3|H4|HR)$/.test(block.tagName);
        if (isHeading && queue.length > 0 && !isPageEmpty()) {
          const remaining = m.maxBodyH - Math.ceil(m.body.getBoundingClientRect().height);
          if (remaining < m.lineH * 2.2) {
            m.body.removeChild(block);
            if (!isPageEmpty()) {
              commitPage();
              startPage();
              queue.unshift(block);
            } else {
              m.body.appendChild(block);
            }
          }
        }
        continue;
      }

      // Does not fit as a whole — remove it first
      m.body.removeChild(block);

      // Case 1: Paragraph — split cleanly at exact word boundary
      if (block.tagName === 'P') {
        const totalWords = countWords(block);
        if (totalWords >= 14) {
          // Binary search for max fitting prefix words
          let lo = 1;
          let hi = totalWords - 1;
          let best = 0;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const part = sliceParagraph(block, 0, mid);
            m.body.appendChild(part);
            const ok = m.fits();
            m.body.removeChild(part);
            if (ok) {
              best = mid;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }

          // Orphan & widow guards (require at least ~2 lines before split, and avoid 1-3 word widow)
          const minPrefix = block.classList.contains('book-first-para') ? 14 : 9;
          const minSuffix = 6;
          if (best >= minPrefix) {
            if (totalWords - best < minSuffix && best - minSuffix >= minPrefix) {
              best = totalWords - minSuffix;
            }
            if (totalWords - best >= 4) {
              // Avoid starting the next page with orphaned punctuation after an inline element
              let secondHalf = sliceParagraph(block, best, totalWords);
              if (/^[,.;:!?)"'\u201d\u2019\]\u2014\u2013]/.test(secondHalf.textContent.trimStart()) && best > minPrefix) {
                best -= 1;
                secondHalf = sliceParagraph(block, best, totalWords);
              }
              const firstHalf = sliceParagraph(block, 0, best);
              firstHalf.classList.add('split-end');
              m.body.appendChild(firstHalf);

              secondHalf.classList.remove('book-first-para', 'split-end');
              secondHalf.classList.add('cont');

              commitPage();
              startPage();
              queue.unshift(secondHalf);
              continue;
            }
          }
        }
      }

      // Case 2: Ordered / unordered list — split between <li> items
      if ((block.tagName === 'UL' || block.tagName === 'OL') && block.children.length > 1) {
        const items = [...block.children];
        const partA = document.createElement(block.tagName);
        for (const a of block.attributes) partA.setAttribute(a.name, a.value);
        m.body.appendChild(partA);

        let splitAt = 0;
        for (let i = 0; i < items.length; i++) {
          partA.appendChild(items[i].cloneNode(true));
          if (m.fits()) {
            splitAt = i + 1;
          } else {
            partA.removeChild(partA.lastChild);
            break;
          }
        }

        if (splitAt > 0 && splitAt < items.length) {
          const partB = document.createElement(block.tagName);
          for (const a of block.attributes) partB.setAttribute(a.name, a.value);
          if (block.tagName === 'OL') {
            const baseStart = parseInt(block.getAttribute('start') || '1', 10);
            partB.setAttribute('start', String(baseStart + splitAt));
          }
          for (let i = splitAt; i < items.length; i++) {
            partB.appendChild(items[i].cloneNode(true));
          }
          commitPage();
          startPage();
          queue.unshift(partB);
          continue;
        }
        m.body.removeChild(partA);
      }

      // Case 3: Move whole block onto next page (unless current page is empty)
      if (!isPageEmpty() && !isPageOnlyOpener()) {
        commitPage();
        startPage();
        queue.unshift(block);
      } else if (isPageOnlyOpener() && pageIdx === 0) {
        // Opener took most of page 1, push block to page 2
        commitPage();
        startPage();
        queue.unshift(block);
      } else {
        // Oversized single element on an empty page — place it so we never loop
        m.body.appendChild(block);
        commitPage();
        startPage();
      }
    }

    // Commit final page if it has content (or if the chapter is empty — keep Page 1 opener!)
    if (m.body.children.length > 0 || built.length === 0) {
      commitPage();
    }

    // Attach subtle end-of-chapter printer's mark & nav on the last page (skip on empty draft)
    const isEmptyDraft = inputBlocks.length === 1 && inputBlocks[0].classList.contains('book-manuscript-empty');
    const endHtml = isEmptyDraft ? '' : renderEndMarkHTML(true);
    const probeEnd = document.createElement('div');
    probeEnd.innerHTML = endHtml;
    const endNode = probeEnd.firstElementChild;
    if (built.length > 0 && endNode) {
      m.body.innerHTML = built[built.length - 1].html;
      m.body.appendChild(endNode);
      if (m.fits()) {
        built[built.length - 1].html = m.body.innerHTML;
      } else {
        // If just the compact ornament fits, append that; full nav stays on frontispiece & colophon
        m.body.removeChild(endNode);
        const mini = document.createElement('div');
        mini.className = 'book-end-mark';
        mini.innerHTML = '<div class="book-end-ornament" aria-hidden="true">❦</div>';
        m.body.appendChild(mini);
        if (m.fits()) {
          built[built.length - 1].html = m.body.innerHTML;
        }
      }
    }

    m.destroy();
    stage.dataset.bookLayout = prevLayout || measureLayout;
    return built;
  }

  // ------------------------------------------------------------------
  // Page / Spread Builders
  // ------------------------------------------------------------------
  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function versoHeadText() {
    if (meta.bookTitle) return meta.bookTitle;
    if (meta.chapterNum && meta.chapter) return `${meta.chapterNum} · ${meta.chapter}`;
    return meta.chapter || 'Book';
  }

  function rectoHeadText() {
    const parts = meta.topic
      ? [meta.subsection || meta.section, meta.topic].filter(Boolean)
      : [meta.section, meta.subsection].filter(Boolean);
    if (parts.length) return parts.join('  ·  ');
    return meta.chapter || '';
  }

  function renderFrontispieceHTML() {
    const mark = meta.bookTitle ? esc(meta.bookTitle) : 'From the Book';
    const tiers = [];
    if (meta.chapter) {
      const chLabel = meta.chapterNum ? `Chapter ${esc(meta.chapterNum)}` : 'Chapter';
      tiers.push(`<div class="bp-tier"><span class="bp-tier-label">${chLabel}</span><span class="bp-tier-chapter">${esc(meta.chapter)}</span></div>`);
    }
    if (meta.section) {
      tiers.push(`<div class="bp-tier"><span class="bp-tier-label">Section</span><span class="bp-tier-section">${esc(meta.section)}</span></div>`);
    }
    if (meta.subsection) {
      const cls = meta.topic ? 'bp-tier-section' : 'bp-tier-sub';
      tiers.push(`<div class="bp-tier"><span class="bp-tier-label">Subsection</span><span class="${cls}">${esc(meta.subsection)}</span></div>`);
    }
    if (meta.topic) {
      tiers.push(`<div class="bp-tier"><span class="bp-tier-label">Topic</span><span class="bp-tier-sub">${esc(meta.topic)}</span></div>`);
    }

    const totalPages = pages.length;
    const mins = wordCount ? Math.max(1, Math.round(wordCount / 220)) : 0;
    const metaBits = [];
    if (meta.status !== 'published') {
      metaBits.push('<span class="bp-draft-badge">Draft</span>');
    } else if (meta.dateNice) {
      metaBits.push(`<span>${esc(meta.dateNice)}</span>`);
    }
    metaBits.push(`<span>${totalPages} ${totalPages === 1 ? 'page' : 'pages'}</span>`);
    if (mins) metaBits.push(`<span>~${mins} min read</span>`);

    const navLinks = [];
    if (meta.prevHref) navLinks.push(`<a href="${esc(meta.prevHref)}">← ${esc(meta.prevTitle)}</a>`);
    if (meta.nextHref) navLinks.push(`<a href="${esc(meta.nextHref)}">${esc(meta.nextTitle)} →</a>`);

    return `
      <div class="book-plate">
        <div class="bp-book-mark">${mark}</div>
        <div class="bp-card">
          ${tiers.join('')}
        </div>
        <div class="bp-meta">${metaBits.join('<span>·</span>')}</div>
        <div class="bp-nav">
          ${navLinks.length ? `<div class="bp-nav-links">${navLinks.join('')}</div>` : ''}
          <a class="bp-nav-back" href="${esc(meta.backHref)}">All chapters</a>
        </div>
      </div>`;
  }

  function renderEndMarkHTML(includeNav) {
    let nav = '';
    if (includeNav && (meta.prevHref || meta.nextHref)) {
      const prev = meta.prevHref
        ? `<a href="${esc(meta.prevHref)}"><small>Previous</small>${esc(meta.prevTitle)}</a>`
        : '<span></span>';
      const next = meta.nextHref
        ? `<a class="end-next" href="${esc(meta.nextHref)}"><small>Next</small>${esc(meta.nextTitle)}</a>`
        : '';
      nav = `<nav class="book-end-nav" aria-label="Adjacent chapters">${prev}${next}</nav>`;
    }
    return `<div class="book-end-mark"><div class="book-end-ornament" aria-hidden="true">❦</div>${nav}</div>`;
  }

  function renderColophonLeafHTML() {
    const next = meta.nextHref
      ? `<div class="bp-tier"><span class="bp-tier-label">Continue Reading</span><a class="bp-tier-sub" href="${esc(meta.nextHref)}">${esc(meta.nextTitle)} →</a></div>`
      : `<div class="bp-tier"><span class="bp-tier-label">End of Chapter</span><span class="bp-tier-section">More pages to follow.</span></div>`;
    const prev = meta.prevHref
      ? `<a href="${esc(meta.prevHref)}">← ${esc(meta.prevTitle)}</a>`
      : '';
    return `
      <div class="book-plate">
        <div class="bp-book-mark">Colophon</div>
        <div class="bp-card">
          <div class="book-end-ornament" aria-hidden="true">❦</div>
          ${next}
        </div>
        <div class="bp-nav">
          ${prev ? `<div class="bp-nav-links">${prev}</div>` : ''}
          <a class="bp-nav-back" href="${esc(meta.backHref)}">All chapters</a>
        </div>
      </div>`;
  }

  function buildSpreads(layout) {
    if (layout === 'spread') {
      // Real hardbound pagination:
      // Spread 0: Frontispiece (verso, left) + Page 1 Chapter Opener (recto, right)
      // Spread 1: Page 2 (verso, left) + Page 3 (recto, right)
      // ...
      // If last page is even (left), pair it with a quiet Colophon leaf on the right.
      const out = [];
      out.push({
        left: { kind: 'plate', html: renderFrontispieceHTML(), num: null },
        right: pages[0] || { kind: 'opener', html: '', num: 1 },
      });
      for (let i = 1; i < pages.length; i += 2) {
        out.push({
          left: pages[i],
          right: pages[i + 1] || { kind: 'colophon', html: renderColophonLeafHTML(), num: null },
        });
      }
      return out;
    }

    // Single-page mode: each printed page is its own view (starting right on Page 1)
    return pages.map(p => ({ single: p }));
  }

  function makePageEl(pageObj, side, layout, canPrev, canNext) {
    const sec = document.createElement('section');
    const classes = ['book-page'];
    if (layout === 'spread') {
      classes.push(side === 'left' ? 'book-page-verso' : 'book-page-recto');
    }
    if (pageObj.kind === 'opener') classes.push('book-page-opener');
    if (pageObj.kind === 'plate' || pageObj.kind === 'colophon') classes.push('book-page-plate');
    sec.className = classes.join(' ');

    const head = document.createElement('div');
    head.className = 'book-running-head';
    if (layout === 'single') {
      head.innerHTML = `<span>${esc(versoHeadText())}</span><span>${esc(rectoHeadText())}</span>`;
    } else {
      head.textContent = side === 'left' ? versoHeadText() : rectoHeadText();
    }

    const body = document.createElement('div');
    body.className = pageObj.kind === 'plate' || pageObj.kind === 'colophon' ? 'book-page-body book-plate-wrap' : 'book-page-body';
    if (pageObj.kind === 'plate' || pageObj.kind === 'colophon') {
      body.style.display = 'flex';
      body.style.flexDirection = 'column';
    }
    body.innerHTML = pageObj.html;

    const folio = document.createElement('div');
    folio.className = 'book-folio';
    folio.textContent = pageObj.num != null ? String(pageObj.num) : '';

    sec.append(head, body, folio);

    // Subtle interactive corner curl cues
    if (layout === 'spread') {
      if (side === 'left') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'book-corner book-corner-prev';
        btn.setAttribute('aria-label', 'Previous spread');
        btn.disabled = !canPrev;
        btn.addEventListener('click', (e) => { e.stopPropagation(); go(-1); });
        sec.appendChild(btn);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'book-corner book-corner-next';
        btn.setAttribute('aria-label', 'Next spread');
        btn.disabled = !canNext;
        btn.addEventListener('click', (e) => { e.stopPropagation(); go(1); });
        sec.appendChild(btn);
      }
    } else if (layout === 'single') {
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'book-corner book-corner-prev';
      prevBtn.setAttribute('aria-label', 'Previous page');
      prevBtn.disabled = !canPrev;
      prevBtn.addEventListener('click', (e) => { e.stopPropagation(); go(-1); });

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'book-corner book-corner-next';
      nextBtn.setAttribute('aria-label', 'Next page');
      nextBtn.disabled = !canNext;
      nextBtn.addEventListener('click', (e) => { e.stopPropagation(); go(1); });

      sec.append(prevBtn, nextBtn);
    }

    return sec;
  }

  // ------------------------------------------------------------------
  // Render Current View
  // ------------------------------------------------------------------
  function updateForeEdges() {
    if (!cover) return;
    const total = Math.max(1, spreads.length - 1);
    const ratio = spreads.length <= 1 ? 0.15 : currentIndex / total;
    const leftW = Math.round(4 + ratio * 9);
    const rightW = Math.round(13 - ratio * 9);
    cover.style.setProperty('--edge-l', leftW + 'px');
    cover.style.setProperty('--edge-r', rightW + 'px');
  }

  function activePageNumbers() {
    const sp = spreads[currentIndex];
    if (!sp) return [1];
    if (sp.single) return [sp.single.num];
    return [sp.left && sp.left.num, sp.right && sp.right.num].filter(Boolean);
  }

  function syncBookmarkUI() {
    const marked = getBookmark();
    const visible = activePageNumbers();
    const isHere = marked != null && visible.includes(marked);
    if (ribbon) {
      ribbon.classList.toggle('is-marked', isHere);
      ribbon.title = isHere
        ? `Bookmarked (p. ${marked}) — click to remove`
        : marked != null
          ? `Jump to bookmark (p. ${marked}) · Shift+click to move here`
          : 'Bookmark this page';
    }
    if (ctrl.bookmarkBtn) {
      ctrl.bookmarkBtn.classList.toggle('is-on', isHere);
      ctrl.bookmarkBtn.textContent = isHere
        ? `Bookmarked`
        : marked != null
          ? `Mark p. ${marked}`
          : 'Bookmark';
    }
  }

  function renderCurrentSpread(turnDir) {
    const layout = effectiveLayout();
    stage.dataset.bookLayout = layout;
    spread.innerHTML = '';

    if (layout === 'scroll') {
      for (const p of pages) {
        spread.appendChild(makePageEl(p, 'single', 'scroll', false, false));
      }
      if (ctrl.status) ctrl.status.textContent = `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`;
      syncBookmarkUI();
      return;
    }

    currentIndex = Math.max(0, Math.min(currentIndex, spreads.length - 1));
    const sp = spreads[currentIndex];
    const canPrev = currentIndex > 0;
    const canNext = currentIndex < spreads.length - 1;

    if (layout === 'spread') {
      spread.appendChild(makePageEl(sp.left, 'left', 'spread', canPrev, canNext));
      spread.appendChild(makePageEl(sp.right, 'right', 'spread', canPrev, canNext));
    } else {
      spread.appendChild(makePageEl(sp.single, 'single', 'single', canPrev, canNext));
    }

    const veil = document.createElement('div');
    veil.className = 'book-turn-veil';
    spread.appendChild(veil);

    if (turnDir) {
      spread.classList.remove('is-turning-next', 'is-turning-prev');
      void spread.offsetWidth;
      spread.classList.add(turnDir > 0 ? 'is-turning-next' : 'is-turning-prev');
      clearTimeout(turnTimer);
      turnTimer = setTimeout(() => spread.classList.remove('is-turning-next', 'is-turning-prev'), 360);
    }

    const nums = activePageNumbers();
    currentPageNum = nums[0] || 1;
    saveSessionPage(currentPageNum);

    if (ctrl.prev) ctrl.prev.disabled = !canPrev;
    if (ctrl.next) ctrl.next.disabled = !canNext;
    if (ctrl.scrub) {
      ctrl.scrub.max = String(Math.max(0, spreads.length - 1));
      ctrl.scrub.value = String(currentIndex);
      ctrl.scrub.disabled = spreads.length <= 1;
    }
    if (ctrl.status) {
      const total = pages.length;
      if (nums.length === 2) ctrl.status.textContent = `Pages ${nums[0]}–${nums[1]} of ${total}`;
      else ctrl.status.textContent = `Page ${nums[0] || 1} of ${total}`;
    }

    updateForeEdges();
    syncBookmarkUI();
  }

  function indexForPage(pageNum) {
    const target = Math.max(1, Math.min(pageNum, pages.length));
    for (let i = 0; i < spreads.length; i++) {
      const sp = spreads[i];
      if (sp.single && sp.single.num === target) return i;
      if (sp.left && sp.left.num === target) return i;
      if (sp.right && sp.right.num === target) return i;
    }
    return 0;
  }

  function go(delta) {
    if (effectiveLayout() === 'scroll') return;
    const next = Math.max(0, Math.min(currentIndex + delta, spreads.length - 1));
    if (next === currentIndex) return;
    currentIndex = next;
    renderCurrentSpread(delta);
  }

  function goToPage(pageNum) {
    if (effectiveLayout() === 'scroll') return;
    const targetIdx = indexForPage(pageNum);
    const dir = targetIdx === currentIndex ? 0 : targetIdx > currentIndex ? 1 : -1;
    currentIndex = targetIdx;
    renderCurrentSpread(dir);
  }

  function rebuild(preservePage) {
    const layout = effectiveLayout();
    stage.dataset.bookLayout = layout;
    document.body.classList.add('book-ready');

    pages = paginate(layout);
    spreads = buildSpreads(layout);
    const desiredPage = preservePage != null ? preservePage : currentPageNum;
    currentIndex = indexForPage(desiredPage);
    renderCurrentSpread(0);

    lastLayoutKey = `${layout}:${prefs.size}:${Math.round(spread.clientWidth / 16)}:${Math.round(spread.clientHeight / 16)}`;
  }

  // ------------------------------------------------------------------
  // Interactions: controls, keyboard, edge click, swipe, ribbon
  // ------------------------------------------------------------------
  if (ctrl.prev) ctrl.prev.addEventListener('click', () => go(-1));
  if (ctrl.next) ctrl.next.addEventListener('click', () => go(1));
  if (ctrl.scrub) {
    ctrl.scrub.addEventListener('input', () => {
      const idx = parseInt(ctrl.scrub.value, 10);
      if (Number.isFinite(idx) && idx !== currentIndex) {
        const dir = idx > currentIndex ? 1 : -1;
        currentIndex = idx;
        renderCurrentSpread(dir);
      }
    });
  }

  if (ctrl.modeBook) {
    ctrl.modeBook.addEventListener('click', () => {
      if (prefs.mode === 'book') return;
      prefs.mode = 'book';
      savePrefs();
      applyPrefsToDOM();
      rebuild(currentPageNum);
    });
  }
  if (ctrl.modeScroll) {
    ctrl.modeScroll.addEventListener('click', () => {
      if (prefs.mode === 'scroll') return;
      prefs.mode = 'scroll';
      savePrefs();
      applyPrefsToDOM();
      rebuild(currentPageNum);
    });
  }

  if (ctrl.sizeDown) {
    ctrl.sizeDown.addEventListener('click', () => {
      const i = SIZES.indexOf(prefs.size);
      if (i > 0) { prefs.size = SIZES[i - 1]; savePrefs(); applyPrefsToDOM(); rebuild(currentPageNum); }
    });
  }
  if (ctrl.sizeUp) {
    ctrl.sizeUp.addEventListener('click', () => {
      const i = SIZES.indexOf(prefs.size);
      if (i < SIZES.length - 1) { prefs.size = SIZES[i + 1]; savePrefs(); applyPrefsToDOM(); rebuild(currentPageNum); }
    });
  }

  ctrl.swatches.forEach(btn => {
    btn.addEventListener('click', () => {
      prefs.theme = btn.dataset.theme;
      savePrefs();
      applyPrefsToDOM();
    });
  });

  function handleBookmarkToggle(shiftKey) {
    const marked = getBookmark();
    const visible = activePageNumbers();
    if (marked != null && visible.includes(marked)) {
      setBookmark(null);
    } else if (marked != null && !shiftKey && effectiveLayout() !== 'scroll') {
      goToPage(marked);
    } else {
      setBookmark(currentPageNum);
    }
  }
  if (ribbon) ribbon.addEventListener('click', (e) => handleBookmarkToggle(e.shiftKey));
  if (ctrl.bookmarkBtn) ctrl.bookmarkBtn.addEventListener('click', () => {
    const marked = getBookmark();
    const visible = activePageNumbers();
    if (marked != null && visible.includes(marked)) setBookmark(null);
    else setBookmark(currentPageNum);
  });

  // Click outer 18% margins of the spread to flip pages (ignoring links & selections)
  spread.addEventListener('click', (e) => {
    if (effectiveLayout() === 'scroll') return;
    if (e.target.closest('a, button, input')) return;
    const sel = window.getSelection();
    if (sel && String(sel).trim()) return;
    const r = spread.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 0.18) go(-1);
    else if (x > 0.82) go(1);
  });

  // Keyboard navigation
  document.addEventListener('keydown', (e) => {
    if (effectiveLayout() === 'scroll') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); }
    else if (e.key === 'Home') { e.preventDefault(); goToPage(1); }
    else if (e.key === 'End') { e.preventDefault(); goToPage(pages.length); }
  });

  // Touch swipe navigation
  let touchStart = null;
  spread.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });
  spread.addEventListener('touchend', (e) => {
    if (!touchStart || effectiveLayout() === 'scroll') return;
    const dx = e.changedTouches[0].clientX - touchStart.x;
    const dy = e.changedTouches[0].clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      go(dx < 0 ? 1 : -1);
    }
  }, { passive: true });

  // Resize handling
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const layout = effectiveLayout();
      const key = `${layout}:${prefs.size}:${Math.round(spread.clientWidth / 16)}:${Math.round(spread.clientHeight / 16)}`;
      if (key !== lastLayoutKey) rebuild(currentPageNum);
    }, 140);
  });

  // Expose tiny hooks for admin-write.js live preview page persistence
  window.__bookGetPage = () => currentPageNum;
  window.__bookSetPage = (n) => goToPage(n);

  // Boot after fonts load so typography measurement is pixel-accurate
  applyPrefsToDOM();
  const initialPage = loadSessionPage();
  let booted = false;
  const start = () => {
    if (booted) return;
    booted = true;
    rebuild(initialPage);
  };

  if (document.fonts && document.fonts.ready) {
    Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 900))]).then(start);
  } else {
    start();
  }
})();
