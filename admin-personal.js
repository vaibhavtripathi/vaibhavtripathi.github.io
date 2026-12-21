/* ==================================================================
   Personal Magazine Editor (admin.html#personal)
   Lossless visual block + HTML editor for personal/index.html backed
   by admin_server.py (/api/personal and /api/assets).
================================================================== */
(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const el = {
    shell: $('personalShell'),
    noServer: $('pNoServer'),
    status: $('pStatus'),
    open: $('pOpen'),
    revert: $('pRevert'),
    save: $('pSave'),
    newPage: $('pNewPage'),
    syncToc: $('pSyncToc'),
    pageList: $('pPageList'),
    modeSeg: $('pModeSeg'),
    wordCount: $('pWordCount'),
    copyLink: $('pCopyLink'),
    visualPane: $('pVisualPane'),
    htmlPane: $('pHtmlPane'),
    htmlArea: $('pHtmlArea'),
    addBar: $('pAddBar'),
    frame: $('pFrame'),
    previewState: $('pPreviewState'),
    previewExpand: $('pPreviewExpand'),
  };
  if (!el.shell) return;

  let loaded = false;
  let hasApi = false;
  let dirty = false;
  let saving = false;
  let mode = 'visual'; // 'visual' | 'html'
  let assets = [];
  let shellTemplate = { head: '', header: '', footer: '', script: '' };
  let pages = [];
  let activeIdx = 0;
  let previewTimer = null;
  let pendingPageId = null;

  // ---------------------------------------------------------------- helpers
  const esc = s => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const pad2 = n => String(n).padStart(2, '0');

  const slugify = s => String(s || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';

  const stripTags = html => {
    const tmp = document.createElement('div');
    tmp.innerHTML = html || '';
    return (tmp.textContent || '').replace(/\s+/g, ' ').trim();
  };

  function pageDisplayTitle(p, idx) {
    const fromOpener = p.hasOpener ? stripTags(p.titleHtml).replace(/\.$/, '') : '';
    const fromHead = (p.headRight || '').trim();
    return fromOpener || fromHead || p.id || `Page ${pad2(idx + 1)}`;
  }

  function setStatus(text, kind) {
    el.status.textContent = text;
    el.status.className = 'w-status' + (kind ? ' is-' + kind : '');
  }

  function syncSaveButtons() {
    el.save.disabled = !hasApi || saving || !pages.length;
    el.save.classList.toggle('is-clean', hasApi && !dirty && !saving);
    el.revert.disabled = !hasApi || saving || !dirty;
    el.save.textContent = saving ? 'Saving…' : 'Save';
  }

  function markDirty(v) {
    dirty = v;
    syncSaveButtons();
    if (v) setStatus('Unsaved changes', 'dirty');
  }

  async function api(method, path, body) {
    const res = await fetch('/api/' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && data.error) || res.statusText || 'request failed');
    return data;
  }

  function updateHashForPage() {
    if (document.body.dataset.view !== 'personal') return;
    const p = pages[activeIdx];
    const hash = p && p.id ? `#personal/${encodeURIComponent(p.id)}` : '#personal';
    history.replaceState(null, '', hash);
    el.open.href = p && p.id ? `/personal/#${p.id}` : '/personal/';
  }

  // ---------------------------------------------------------------- HTML <-> Model
  function parseCaption(fig) {
    const cap = fig.querySelector('figcaption.mg-fig-cap');
    if (!cap) return { capLabel: '', capHtml: '' };
    const clone = cap.cloneNode(true);
    const strong = clone.querySelector('strong');
    let capLabel = '';
    if (strong) {
      capLabel = strong.textContent.trim();
      strong.remove();
    }
    return { capLabel, capHtml: clone.innerHTML.trim() };
  }

  function parseBlock(node) {
    const tag = node.tagName;
    if (tag === 'P') {
      const clone = node.cloneNode(true);
      const endMark = !!clone.querySelector('.mg-end-mark');
      clone.querySelectorAll('.mg-end-mark').forEach(n => n.remove());
      return {
        type: 'paragraph',
        html: clone.innerHTML.replace(/\s+/g, ' ').trim(),
        dropcap: node.classList.contains('mg-dropcap'),
        indent: node.classList.contains('mg-indent'),
        endMark,
      };
    }

    if ((tag === 'H2' || tag === 'H3') && node.classList.contains('mg-subhead')) {
      const clone = node.cloneNode(true);
      const numEl = clone.querySelector('span');
      let num = '';
      if (numEl && numEl === clone.firstElementChild) {
        num = numEl.textContent.trim();
        numEl.remove();
      }
      const st = (node.getAttribute('style') || '').replace(/\s+/g, '');
      return {
        type: 'subhead',
        tag: tag.toLowerCase(),
        num,
        html: clone.innerHTML.trim(),
        noTopRule: st.includes('border-top:0'),
      };
    }

    if (tag === 'FIGURE' && node.classList.contains('mg-float-photo')) {
      const img = node.querySelector('img');
      const { capLabel, capHtml } = parseCaption(node);
      return {
        type: 'photo',
        src: img ? (img.getAttribute('src') || '') : '',
        alt: img ? (img.getAttribute('alt') || '') : '',
        capLabel,
        capHtml,
      };
    }

    if (tag === 'FIGURE' && node.classList.contains('mg-pullquote')) {
      const bq = node.querySelector('blockquote');
      const fc = node.querySelector('figcaption');
      let q = bq ? bq.innerHTML.replace(/\s+/g, ' ').trim() : '';
      q = q.replace(/^[\u201c"]|[\u201d"]$/g, '').trim();
      return {
        type: 'pullquote',
        quoteHtml: q,
        captionHtml: fc ? fc.innerHTML.trim() : '',
      };
    }

    if (tag === 'FIGURE' && node.querySelector('svg')) {
      const layoutClass = node.classList.contains('mg-float-orbit')
        ? 'mg-float-orbit'
        : node.classList.contains('mg-float-chart-left')
          ? 'mg-float-chart-left'
          : 'mg-float-chart-right';
      const svg = node.querySelector('svg');
      const { capLabel, capHtml } = parseCaption(node);
      return {
        type: 'figure',
        layoutClass,
        svg: svg.outerHTML,
        capLabel,
        capHtml,
      };
    }

    if (tag === 'ASIDE' && node.classList.contains('mg-float-box')) {
      const soft = node.classList.contains('is-soft');
      const headEl = node.querySelector('.mg-box-head');
      const heading = headEl ? headEl.textContent.trim() : '';
      const headingTag = headEl ? headEl.tagName.toLowerCase() : 'h2';
      const ariaLabel = node.getAttribute('aria-label') || heading;

      const tocList = node.querySelector('.mg-toc-list');
      if (tocList) {
        const items = [...tocList.querySelectorAll('li')].map(li => ({
          href: li.querySelector('a')?.getAttribute('href') || '#',
          num: li.querySelector('.mg-toc-num')?.textContent.trim() || '',
          name: li.querySelector('.mg-toc-name')?.textContent.trim() || '',
          sub: li.querySelector('.mg-toc-sub')?.textContent.trim() || '',
        }));
        return { type: 'box', kind: 'toc', soft, heading, headingTag, ariaLabel, items };
      }

      const dl = node.querySelector('.mg-dl');
      if (dl) {
        const items = [...dl.querySelectorAll(':scope > div')].map(div => ({
          term: div.querySelector('dt')?.textContent.trim() || '',
          desc: div.querySelector('dd')?.innerHTML.trim() || '',
        }));
        return { type: 'box', kind: 'dl', soft, heading, headingTag, ariaLabel, items };
      }

      const notes = node.querySelector('.mg-notes-list');
      if (notes) {
        const items = [...notes.querySelectorAll('li')].map(li => ({
          label: li.querySelector('span')?.textContent.trim() || '',
          meta: li.querySelector('small')?.textContent.trim() || '',
        }));
        return { type: 'box', kind: 'notes', soft, heading, headingTag, ariaLabel, items };
      }
    }

    if (tag === 'DIV' && node.classList.contains('mg-desk-note')) {
      const clone = node.cloneNode(true);
      const b = clone.querySelector('b');
      let label = '';
      if (b) {
        label = b.textContent.trim();
        b.remove();
      }
      return { type: 'note', label, html: clone.innerHTML.replace(/\s+/g, ' ').trim() };
    }

    if (tag === 'NAV' && node.classList.contains('mg-companion')) {
      const heading = node.querySelector('.mg-companion-head')?.textContent.trim() || 'Continue Exploring';
      const ariaLabel = node.getAttribute('aria-label') || 'Explore the rest of the site';
      const links = [...node.querySelectorAll('a')].map(a => ({
        href: a.getAttribute('href') || '',
        title: a.querySelector('span')?.textContent.trim() || a.textContent.trim(),
        tag: a.querySelector('small')?.textContent.trim() || '',
      }));
      return { type: 'companion', heading, ariaLabel, links };
    }

    return { type: 'raw', html: node.outerHTML };
  }

  function parseArticle(article, idx) {
    const head = article.querySelector(':scope > header.mg-head');
    const headLeft = head?.querySelector('span')?.innerHTML.trim() || '<strong>Personal</strong>';
    const headRight = head?.querySelector('em')?.textContent.trim() || '';

    const opener = article.querySelector(':scope > div.mg-opener');
    const titleEl = opener?.querySelector('h1, h2');
    const standEl = opener?.querySelector('.mg-standfirst');
    const kickerEl = opener?.querySelector('.label');

    const flow = article.querySelector(':scope > div.mg-flow');
    const blocks = flow ? [...flow.children].map(parseBlock) : [];

    return {
      id: article.getAttribute('id') || `page-${idx + 1}`,
      headLeft,
      headRight,
      hasOpener: !!opener,
      kicker: kickerEl ? kickerEl.textContent.trim() : '',
      titleTag: titleEl ? titleEl.tagName.toLowerCase() : (idx === 0 ? 'h1' : 'h2'),
      titleHtml: titleEl ? titleEl.innerHTML.trim() : '',
      standfirstHtml: standEl ? standEl.innerHTML.replace(/\s+/g, ' ').trim() : '',
      blocks,
    };
  }

  function parseDocument(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const headHtml = doc.head ? doc.head.innerHTML.trim() : '';
    const headerEl = doc.querySelector('body > header.site-header');
    const footerEl = doc.querySelector('body > footer.site-footer');
    const scripts = [...doc.querySelectorAll('body > script')].map(s => s.outerHTML).join('\n  ');

    shellTemplate = {
      head: headHtml,
      header: headerEl ? headerEl.outerHTML : '',
      footer: footerEl ? footerEl.outerHTML : '',
      script: scripts,
    };

    const articles = [...doc.querySelectorAll('.mg-stack > article.mg-a4')];
    pages = articles.map((a, i) => parseArticle(a, i));
  }

  function serializeBlock(b, previewAttr) {
    const da = previewAttr || '';
    if (b.type === 'paragraph') {
      const cls = [b.dropcap ? 'mg-dropcap' : '', b.indent ? 'mg-indent' : ''].filter(Boolean).join(' ');
      const clsAttr = cls ? ` class="${cls}"` : '';
      const mark = b.endMark ? '<span class="mg-end-mark" aria-hidden="true"></span>' : '';
      return `          <p${clsAttr}${da}>\n            ${b.html}${mark}\n          </p>`;
    }

    if (b.type === 'subhead') {
      const tag = b.tag === 'h3' ? 'h3' : 'h2';
      const st = b.noTopRule ? ' style="margin-top:0; border-top:0; padding-top:0;"' : '';
      const num = b.num ? `<span>${esc(b.num)}</span>` : '';
      return `          <${tag} class="mg-subhead"${st}${da}>${num}${b.html}</${tag}>`;
    }

    if (b.type === 'photo') {
      const capStrong = b.capLabel ? `<strong>${esc(b.capLabel)}</strong> ` : '';
      const cap = (b.capLabel || b.capHtml)
        ? `\n            <figcaption class="mg-fig-cap">\n              ${capStrong}${b.capHtml}\n            </figcaption>`
        : '';
      return `          <figure class="mg-fig mg-float-photo"${da}>\n            <div class="mg-photo-frame">\n              <img src="${esc(b.src)}" alt="${esc(b.alt)}" />\n            </div>${cap}\n          </figure>`;
    }

    if (b.type === 'pullquote') {
      const cap = b.captionHtml ? `\n            <figcaption>${b.captionHtml}</figcaption>` : '';
      return `          <figure class="mg-pullquote"${da}>\n            <blockquote>\n              &ldquo;${b.quoteHtml}&rdquo;\n            </blockquote>${cap}\n          </figure>`;
    }

    if (b.type === 'figure') {
      const cls = b.layoutClass || 'mg-float-chart-right';
      const capStrong = b.capLabel ? `<strong>${esc(b.capLabel)}</strong> ` : '';
      const cap = (b.capLabel || b.capHtml)
        ? `\n            <figcaption class="mg-fig-cap">\n              ${capStrong}${b.capHtml}\n            </figcaption>`
        : '';
      return `          <figure class="mg-fig ${cls}"${da}>\n            ${b.svg}${cap}\n          </figure>`;
    }

    if (b.type === 'box') {
      const cls = 'mg-float-box' + (b.soft ? ' is-soft' : '');
      const htag = b.headingTag === 'h3' ? 'h3' : 'h2';
      const head = b.heading ? `\n            <${htag} class="mg-box-head">${esc(b.heading)}</${htag}>` : '';
      let inner = '';
      if (b.kind === 'toc') {
        const lis = (b.items || []).map(it =>
          `              <li>\n                <a href="${esc(it.href)}">\n                  <span class="mg-toc-num">${esc(it.num)}</span>\n                  <span>\n                    <span class="mg-toc-name">${esc(it.name)}</span>\n                    <span class="mg-toc-sub">${esc(it.sub)}</span>\n                  </span>\n                </a>\n              </li>`
        ).join('\n');
        inner = `\n            <ol class="mg-toc-list">\n${lis}\n            </ol>`;
      } else if (b.kind === 'dl') {
        const rows = (b.items || []).map(it =>
          `              <div>\n                <dt>${esc(it.term)}</dt>\n                <dd>${it.desc}</dd>\n              </div>`
        ).join('\n');
        inner = `\n            <dl class="mg-dl">\n${rows}\n            </dl>`;
      } else if (b.kind === 'notes') {
        const lis = (b.items || []).map(it =>
          `              <li><span>${esc(it.label)}</span><small>${esc(it.meta)}</small></li>`
        ).join('\n');
        inner = `\n            <ul class="mg-notes-list">\n${lis}\n            </ul>`;
      }
      return `          <aside class="${cls}" aria-label="${esc(b.ariaLabel || b.heading || 'Editorial box')}"${da}>${head}${inner}\n          </aside>`;
    }

    if (b.type === 'note') {
      const lbl = b.label ? `<b>${esc(b.label)}</b> ` : '';
      return `          <div class="mg-desk-note"${da}>\n            ${lbl}${b.html}\n          </div>`;
    }

    if (b.type === 'companion') {
      const links = (b.links || []).map(l =>
        `            <a href="${esc(l.href)}">\n              <span>${esc(l.title)}</span>\n              <small>${esc(l.tag)}</small>\n            </a>`
      ).join('\n');
      return `          <nav class="mg-companion" aria-label="${esc(b.ariaLabel || 'Continue exploring')}"${da}>\n            <span class="mg-companion-head">${esc(b.heading || 'Continue Exploring')}</span>\n${links}\n          </nav>`;
    }

    return b.html || '';
  }

  function serializeArticle(p, idx, total, forPreview) {
    const folio = pad2(idx + 1);
    const prev = idx > 0 ? pages[idx - 1] : null;
    const next = idx + 1 < total ? pages[idx + 1] : null;
    const disp = pageDisplayTitle(p, idx);

    let opener = '';
    if (p.hasOpener) {
      const ttag = idx === 0 ? 'h1' : (p.titleTag === 'h1' ? 'h1' : 'h2');
      const kicker = p.kicker ? `\n          <p class="label">${esc(p.kicker)}</p>` : '';
      const title = p.titleHtml ? `\n          <${ttag} class="serif">${p.titleHtml}</${ttag}>` : '';
      const stand = p.standfirstHtml ? `\n          <p class="mg-standfirst">\n            ${p.standfirstHtml}\n          </p>` : '';
      const opAttr = forPreview ? ` data-p-opener="${idx}"` : '';
      opener = `\n        <div class="mg-opener"${opAttr}>${kicker}${title}${stand}\n        </div>\n`;
    }

    const flowBlocks = p.blocks.map((b, bi) => {
      const attr = forPreview ? ` data-p-page="${idx}" data-p-block="${bi}"` : '';
      return serializeBlock(b, attr);
    }).join('\n\n');

    const footLeft = prev
      ? `<a class="mg-foot-link" href="#${esc(prev.id)}">&larr; Page ${pad2(idx)} &middot; ${esc(pageDisplayTitle(prev, idx - 1).slice(0, 28))}</a>`
      : `<span>Vaibhav Tripathi &middot; Personal</span>`;
    const footRight = next
      ? `<a class="mg-foot-link" href="#${esc(next.id)}">Continued on p. ${pad2(idx + 2)} &rarr;</a>`
      : `<a class="mg-foot-link" href="../">Back to Home &rarr;</a>`;

    return `      <article class="mg-a4" id="${esc(p.id)}" aria-label="Magazine page ${idx + 1} — ${esc(disp)}">
        <header class="mg-head">
          <span>${p.headLeft}</span>
          <em>${esc(p.headRight || disp)}</em>
        </header>${opener}
        <div class="mg-flow">
${flowBlocks}
        </div>

        <footer class="mg-foot">
          ${footLeft}
          <span class="mg-foot-folio">${folio}</span>
          ${footRight}
        </footer>
      </article>`;
  }

  function serializeFullDocument(forPreview) {
    const railLinks = pages.map((p, i) => {
      const active = i === (forPreview ? activeIdx : 0) ? ' class="is-active"' : '';
      const title = `Page ${pad2(i + 1)} — ${pageDisplayTitle(p, i)}`;
      return `      <a href="#${esc(p.id)}"${active} title="${esc(title)}">${pad2(i + 1)}</a>`;
    }).join('\n');

    const stackParts = [];
    pages.forEach((p, i) => {
      stackParts.push(serializeArticle(p, i, pages.length, forPreview));
      if (i + 1 < pages.length) {
        const nxt = pages[i + 1];
        const nxtTitle = pageDisplayTitle(nxt, i + 1);
        stackParts.push(
`      <div class="mg-connector" aria-hidden="true">
        <a href="#${esc(nxt.id)}">Turn to page ${pad2(i + 2)} &middot; ${esc(nxtTitle)} &darr;</a>
      </div>`
        );
      }
    });

    const previewHeadExtra = forPreview
      ? `\n  <base href="/personal/" />\n  <style>[data-p-block],[data-p-opener]{cursor:pointer;transition:outline-color .15s;}[data-p-block]:hover,[data-p-opener]:hover{outline:1.5px dashed rgba(75,31,130,.5);outline-offset:4px;}</style>`
      : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  ${shellTemplate.head}${previewHeadExtra}
</head>
<body class="is-magazine">
  ${shellTemplate.header}

  <main>
    <!-- Floating A4 Folio Navigator -->
    <nav class="mg-rail" id="mgRail" aria-label="Personal magazine pages">
${railLinks}
      <button type="button" onclick="window.print()" title="Print A4 magazine pages" aria-label="Print A4 pages">&#x2399;</button>
    </nav>

    <div class="mg-stack">

${stackParts.join('\n\n')}

    </div>
  </main>

  ${shellTemplate.footer}

  ${shellTemplate.script}
</body>
</html>`;
  }

  // ---------------------------------------------------------------- inline formatting helper
  function wrapSelection(textarea, kind, onUpdate) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const sel = textarea.value.slice(start, end);
    let rep = '';
    let caretStart = start;
    let caretEnd = start;

    if (kind === 'em') {
      const inner = sel || 'emphasis';
      rep = `<em>${inner}</em>`;
      caretStart = start + 4;
      caretEnd = caretStart + inner.length;
    } else if (kind === 'strong') {
      const inner = sel || 'bold';
      rep = `<strong>${inner}</strong>`;
      caretStart = start + 8;
      caretEnd = caretStart + inner.length;
    } else if (kind === 'hl') {
      const inner = sel || 'highlight';
      rep = `<span class="hl">${inner}</span>`;
      caretStart = start + 17;
      caretEnd = caretStart + inner.length;
    } else if (kind === 'link') {
      const url = prompt('Link URL (e.g. ../writing/ or https://...):', '../writing/');
      if (!url) return;
      const inner = sel || 'link text';
      rep = `<a href="${esc(url)}">${inner}</a>`;
      caretStart = start + rep.length;
      caretEnd = caretStart;
    } else if (kind === 'mdash') {
      rep = '—';
      caretStart = start + 1;
      caretEnd = caretStart;
    }

    textarea.focus();
    textarea.setRangeText(rep, start, end, 'end');
    textarea.setSelectionRange(caretStart, caretEnd);
    onUpdate(textarea.value);
  }

  function makeInlineBar(targetInput, onUpdate, opts = {}) {
    const bar = document.createElement('div');
    bar.className = 'p-inline-bar';
    const btns = [
      ['em', 'Italic'],
      ['strong', 'Bold'],
      ...(opts.hl ? [['hl', 'Highlight']] : []),
      ...(opts.link !== false ? [['link', 'Link']] : []),
      ['mdash', '—'],
    ];
    for (const [k, label] of btns) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'a-btn a-btn-sm';
      b.textContent = label;
      b.addEventListener('click', () => wrapSelection(targetInput, k, onUpdate));
      bar.appendChild(b);
    }
    return bar;
  }

  // ---------------------------------------------------------------- render left page list
  function renderPageList() {
    el.pageList.innerHTML = '';
    pages.forEach((p, idx) => {
      const li = document.createElement('li');
      li.className = 'p-page-item' + (idx === activeIdx ? ' is-on' : '');
      li.innerHTML = `
        <span class="p-page-num">${pad2(idx + 1)}</span>
        <span class="p-page-meta">
          <span class="p-page-title"></span>
          <span class="p-page-id"></span>
        </span>
        <span class="p-page-ops">
          <button type="button" class="p-icon-btn" data-op="up" title="Move page up"${idx === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" class="p-icon-btn" data-op="down" title="Move page down"${idx === pages.length - 1 ? ' disabled' : ''}>↓</button>
          <button type="button" class="p-icon-btn is-danger" data-op="del" title="Delete page"${pages.length <= 1 ? ' disabled' : ''}>✕</button>
        </span>`;
      li.querySelector('.p-page-title').textContent = pageDisplayTitle(p, idx);
      li.querySelector('.p-page-id').textContent = '#' + p.id;
      li.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-op]');
        if (btn) {
          e.stopPropagation();
          const op = btn.dataset.op;
          if (op === 'up' && idx > 0) {
            [pages[idx - 1], pages[idx]] = [pages[idx], pages[idx - 1]];
            activeIdx = idx - 1;
            onModelChange(true);
          } else if (op === 'down' && idx + 1 < pages.length) {
            [pages[idx + 1], pages[idx]] = [pages[idx], pages[idx + 1]];
            activeIdx = idx + 1;
            onModelChange(true);
          } else if (op === 'del' && pages.length > 1) {
            if (!confirm(`Delete page ${pad2(idx + 1)} ("${pageDisplayTitle(p, idx)}")?`)) return;
            pages.splice(idx, 1);
            activeIdx = Math.min(activeIdx, pages.length - 1);
            onModelChange(true);
          }
          return;
        }
        selectPage(idx);
      });
      el.pageList.appendChild(li);
    });
  }

  function selectPage(idx) {
    if (mode === 'html') applyHtmlPaneToActivePage();
    activeIdx = Math.max(0, Math.min(idx, pages.length - 1));
    updateHashForPage();
    renderPageList();
    renderEditor();
    scrollPreviewToActivePage();
  }

  function updateWordCount() {
    const p = pages[activeIdx];
    if (!p) { el.wordCount.textContent = ''; return; }
    const texts = [
      p.hasOpener ? stripTags(p.titleHtml) : '',
      p.hasOpener ? stripTags(p.standfirstHtml) : '',
      ...p.blocks.map(b => {
        if (b.type === 'paragraph' || b.type === 'subhead' || b.type === 'note') return stripTags(b.html);
        if (b.type === 'pullquote') return stripTags(b.quoteHtml);
        return '';
      }),
    ].join(' ');
    const words = (texts.match(/\S+/g) || []).length;
    el.wordCount.textContent = `Page ${pad2(activeIdx + 1)} · ${words} words`;
  }

  // ---------------------------------------------------------------- render visual block editor
  function makeField(labelText, inputEl, extraCls = '') {
    const wrap = document.createElement('label');
    wrap.className = 'a-field' + (extraCls ? ' ' + extraCls : '');
    const sp = document.createElement('span');
    sp.innerHTML = labelText;
    wrap.append(sp, inputEl);
    return wrap;
  }

  function renderPageHeaderCard(p) {
    const card = document.createElement('div');
    card.className = 'p-card is-page-head';
    card.dataset.cardKind = 'opener';

    const head = document.createElement('div');
    head.className = 'p-card-head';
    head.innerHTML = `<span class="p-card-tag">Page ${pad2(activeIdx + 1)} · Header &amp; Opener</span>`;

    const openerToggle = document.createElement('label');
    openerToggle.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--a-dim);cursor:pointer;';
    const openerChk = document.createElement('input');
    openerChk.type = 'checkbox';
    openerChk.checked = p.hasOpener;
    openerChk.addEventListener('change', () => {
      p.hasOpener = openerChk.checked;
      onModelChange(true);
    });
    openerToggle.append(openerChk, document.createTextNode('Show title opener'));
    head.appendChild(openerToggle);
    card.appendChild(head);

    // Row 1: Anchor ID + Running head right + left
    const r1 = document.createElement('div');
    r1.className = 'p-row';

    const idIn = document.createElement('input');
    idIn.value = p.id;
    idIn.placeholder = 'e.g. life-and-laughter';
    idIn.addEventListener('input', () => {
      p.id = slugify(idIn.value);
      updateHashForPage();
      renderPageList();
      onModelChange(false);
    });
    idIn.addEventListener('blur', () => { idIn.value = p.id; });

    const headRightIn = document.createElement('input');
    headRightIn.value = p.headRight;
    headRightIn.placeholder = 'Right running title';
    headRightIn.addEventListener('input', () => {
      p.headRight = headRightIn.value;
      renderPageList();
      onModelChange(false);
    });

    const headLeftIn = document.createElement('input');
    headLeftIn.value = p.headLeft;
    headLeftIn.placeholder = '<strong>Personal</strong> · Feature';
    headLeftIn.addEventListener('input', () => {
      p.headLeft = headLeftIn.value;
      onModelChange(false);
    });

    r1.append(
      makeField('Anchor ID <i>(#hash)</i>', idIn),
      makeField('Running Title <i>(top-right)</i>', headRightIn),
      makeField('Running Label <i>(top-left HTML)</i>', headLeftIn),
    );
    card.appendChild(r1);

    if (p.hasOpener) {
      const r2 = document.createElement('div');
      r2.className = 'p-row';
      const kickerIn = document.createElement('input');
      kickerIn.value = p.kicker;
      kickerIn.placeholder = 'e.g. Page 02 · Featured Reflection';
      kickerIn.addEventListener('input', () => { p.kicker = kickerIn.value; onModelChange(false); });

      const titleIn = document.createElement('input');
      titleIn.value = p.titleHtml;
      titleIn.placeholder = 'Life and <em>Laughter</em>.';
      titleIn.addEventListener('input', () => {
        p.titleHtml = titleIn.value;
        renderPageList();
        onModelChange(false);
      });

      r2.append(
        makeField('Kicker label', kickerIn),
        makeField('Display Title <i>(&lt;em&gt; = purple italic)</i>', titleIn),
      );
      card.appendChild(r2);

      const standWrap = document.createElement('div');
      standWrap.className = 'a-field';
      const standHead = document.createElement('div');
      standHead.className = 'w-body-head';
      const standLbl = document.createElement('span');
      standLbl.innerHTML = 'Standfirst <i>(italic deck under title)</i>';
      const standTa = document.createElement('textarea');
      standTa.rows = 2;
      standTa.value = p.standfirstHtml;
      standTa.addEventListener('input', () => { p.standfirstHtml = standTa.value; onModelChange(false); });
      standHead.append(standLbl, makeInlineBar(standTa, v => { p.standfirstHtml = v; onModelChange(false); }, { hl: true }));
      standWrap.append(standHead, standTa);
      card.appendChild(standWrap);
    }

    return card;
  }

  function renderBlockCard(p, b, bi) {
    const card = document.createElement('div');
    card.className = 'p-card';
    card.dataset.blockIndex = bi;

    const typeLabels = {
      paragraph: 'Paragraph',
      subhead: 'Subheading',
      photo: 'Photo Plate',
      pullquote: 'Pull Quote',
      figure: 'SVG Infographic',
      box: b.kind === 'toc' ? 'Table of Contents Box' : b.kind === 'dl' ? 'Dossier Box' : 'List Box',
      note: 'Margin Note',
      companion: 'Companion Links',
      raw: 'Custom HTML',
    };

    const head = document.createElement('div');
    head.className = 'p-card-head';
    head.innerHTML = `<span class="p-card-tag${b.type === 'paragraph' ? ' is-muted' : ''}">${typeLabels[b.type] || 'Block'}</span>`;

    const actions = document.createElement('div');
    actions.className = 'p-card-actions';
    const mkOp = (sym, title, fn, disabled = false, danger = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'p-icon-btn' + (danger ? ' is-danger' : '');
      btn.textContent = sym;
      btn.title = title;
      btn.disabled = disabled;
      btn.addEventListener('click', fn);
      return btn;
    };
    actions.append(
      mkOp('↑', 'Move block up', () => {
        [p.blocks[bi - 1], p.blocks[bi]] = [p.blocks[bi], p.blocks[bi - 1]];
        onModelChange(true);
      }, bi === 0),
      mkOp('↓', 'Move block down', () => {
        [p.blocks[bi + 1], p.blocks[bi]] = [p.blocks[bi], p.blocks[bi + 1]];
        onModelChange(true);
      }, bi === p.blocks.length - 1),
      mkOp('⧉', 'Duplicate block', () => {
        p.blocks.splice(bi + 1, 0, JSON.parse(JSON.stringify(b)));
        onModelChange(true);
      }),
      mkOp('✕', 'Delete block', () => {
        p.blocks.splice(bi, 1);
        onModelChange(true);
      }, false, true),
    );
    head.appendChild(actions);
    card.appendChild(head);

    // ---- Paragraph
    if (b.type === 'paragraph') {
      const ta = document.createElement('textarea');
      ta.rows = Math.max(3, Math.min(8, Math.ceil((b.html || '').length / 72)));
      ta.value = b.html;
      ta.placeholder = 'Write paragraph…';
      ta.addEventListener('input', () => { b.html = ta.value; onModelChange(false); });

      const barRow = document.createElement('div');
      barRow.className = 'w-body-head';
      const chks = document.createElement('div');
      chks.className = 'p-checks';
      const mkChk = (label, key) => {
        const l = document.createElement('label');
        const c = document.createElement('input');
        c.type = 'checkbox';
        c.checked = !!b[key];
        c.addEventListener('change', () => {
          b[key] = c.checked;
          if (key === 'dropcap' && c.checked) b.indent = false;
          if (key === 'indent' && c.checked) b.dropcap = false;
          onModelChange(true);
        });
        l.append(c, document.createTextNode(label));
        return l;
      };
      chks.append(mkChk('Drop cap', 'dropcap'), mkChk('Indent', 'indent'), mkChk('End mark ■', 'endMark'));
      barRow.append(chks, makeInlineBar(ta, v => { b.html = v; onModelChange(false); }, { hl: true }));
      card.append(barRow, ta);
    }

    // ---- Subheading
    else if (b.type === 'subhead') {
      const r = document.createElement('div');
      r.className = 'p-row';
      const numIn = document.createElement('input');
      numIn.value = b.num;
      numIn.placeholder = '01';
      numIn.addEventListener('input', () => { b.num = numIn.value; onModelChange(false); });

      const txtIn = document.createElement('input');
      txtIn.value = b.html;
      txtIn.placeholder = 'Section heading with <em>emphasis</em>';
      txtIn.addEventListener('input', () => { b.html = txtIn.value; onModelChange(false); });

      r.append(makeField('No.', numIn, 'p-sm'), makeField('Heading HTML', txtIn));
      const chks = document.createElement('div');
      chks.className = 'w-body-head';
      const l = document.createElement('label');
      l.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--a-dim);cursor:pointer;';
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = !!b.noTopRule;
      c.addEventListener('change', () => { b.noTopRule = c.checked; onModelChange(false); });
      l.append(c, document.createTextNode('Top of page (no top divider line)'));
      chks.append(l, makeInlineBar(txtIn, v => { b.html = v; onModelChange(false); }, { link: false }));
      card.append(r, chks);
    }

    // ---- Photo
    else if (b.type === 'photo') {
      const wrap = document.createElement('div');
      wrap.className = 'p-photo-row';
      const thumb = document.createElement('img');
      thumb.className = 'p-photo-thumb';
      const previewSrc = s => s.startsWith('../') ? '/' + s.slice(3) : s;
      thumb.src = previewSrc(b.src || '../assets/personal.jpg');
      thumb.alt = '';

      const controls = document.createElement('div');
      controls.style.cssText = 'display:flex;flex-direction:column;gap:8px;min-width:0;';

      const pickRow = document.createElement('div');
      pickRow.className = 'p-row';
      const sel = document.createElement('select');
      const curName = (b.src || '').replace(/^\.\.\/assets\//, '');
      const opts = new Set(assets);
      if (curName) opts.add(curName);
      for (const name of opts) {
        const o = document.createElement('option');
        o.value = `../assets/${name}`;
        o.textContent = name;
        if (b.src === o.value) o.selected = true;
        sel.appendChild(o);
      }
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Custom path…';
      if (b.src && !b.src.startsWith('../assets/')) customOpt.selected = true;
      sel.appendChild(customOpt);

      sel.addEventListener('change', () => {
        if (sel.value === '__custom__') {
          const next = prompt('Image URL or relative path:', b.src || '../assets/');
          if (next) { b.src = next; thumb.src = previewSrc(next); onModelChange(true); }
        } else {
          b.src = sel.value;
          thumb.src = previewSrc(b.src);
          onModelChange(false);
        }
      });

      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'a-btn a-btn-sm p-fit';
      uploadBtn.textContent = 'Upload photo…';
      const fileIn = document.createElement('input');
      fileIn.type = 'file';
      fileIn.accept = 'image/*';
      fileIn.hidden = true;
      uploadBtn.addEventListener('click', () => fileIn.click());
      fileIn.addEventListener('change', async () => {
        const file = fileIn.files[0];
        if (!file) return;
        uploadBtn.textContent = 'Uploading…';
        uploadBtn.disabled = true;
        try {
          const dataUrl = await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = () => rej(new Error('Could not read file'));
            fr.readAsDataURL(file);
          });
          const resp = await api('POST', 'assets', { filename: file.name, data_url: dataUrl });
          assets = resp.assets || assets;
          b.src = resp.path;
          setStatus(`Uploaded assets/${resp.filename}`, 'ok');
          onModelChange(true);
        } catch (err) {
          setStatus('Upload failed: ' + err.message, 'bad');
        } finally {
          uploadBtn.textContent = 'Upload photo…';
          uploadBtn.disabled = false;
        }
      });

      pickRow.append(makeField('Image in assets/', sel), uploadBtn, fileIn);

      const capRow = document.createElement('div');
      capRow.className = 'p-row';
      const lblIn = document.createElement('input');
      lblIn.value = b.capLabel;
      lblIn.placeholder = 'Plate I';
      lblIn.addEventListener('input', () => { b.capLabel = lblIn.value; onModelChange(false); });
      const altIn = document.createElement('input');
      altIn.value = b.alt;
      altIn.placeholder = 'Accessible image description';
      altIn.addEventListener('input', () => { b.alt = altIn.value; onModelChange(false); });
      capRow.append(makeField('Plate label', lblIn, 'p-sm'), makeField('Alt text', altIn));

      const capTa = document.createElement('textarea');
      capTa.rows = 2;
      capTa.value = b.capHtml;
      capTa.placeholder = 'Photo caption…';
      capTa.addEventListener('input', () => { b.capHtml = capTa.value; onModelChange(false); });

      controls.append(pickRow, capRow, makeField('Caption', capTa));
      wrap.append(thumb, controls);
      card.appendChild(wrap);
    }

    // ---- Pull Quote
    else if (b.type === 'pullquote') {
      const qTa = document.createElement('textarea');
      qTa.rows = 2;
      qTa.value = b.quoteHtml;
      qTa.placeholder = 'Memorable pull quote…';
      qTa.addEventListener('input', () => { b.quoteHtml = qTa.value; onModelChange(false); });

      const capIn = document.createElement('input');
      capIn.value = b.captionHtml;
      capIn.placeholder = 'Vaibhav Tripathi · Personal Notes';
      capIn.addEventListener('input', () => { b.captionHtml = capIn.value; onModelChange(false); });

      card.append(makeField('Quote', qTa), makeField('Attribution', capIn));
    }

    // ---- Editorial Box (TOC / Dossier / Notes)
    else if (b.type === 'box') {
      const topRow = document.createElement('div');
      topRow.className = 'p-row';
      const hIn = document.createElement('input');
      hIn.value = b.heading;
      hIn.placeholder = 'Box heading';
      hIn.addEventListener('input', () => { b.heading = hIn.value; onModelChange(false); });

      const kindSel = document.createElement('select');
      [['dl', 'Dossier (Term + Detail)'], ['notes', 'Compact List'], ['toc', 'Issue TOC']].forEach(([k, lbl]) => {
        const o = document.createElement('option');
        o.value = k; o.textContent = lbl;
        if (b.kind === k) o.selected = true;
        kindSel.appendChild(o);
      });
      kindSel.addEventListener('change', () => {
        const nk = kindSel.value;
        if (nk === b.kind) return;
        b.kind = nk;
        if (nk === 'dl') b.items = [{ term: 'Label', desc: 'Short description.' }];
        else if (nk === 'notes') b.items = [{ label: 'Item title', meta: 'Soon' }];
        else b.items = pages.map((pg, i) => ({ href: '#' + pg.id, num: pad2(i + 1), name: pageDisplayTitle(pg, i), sub: '' }));
        onModelChange(true);
      });

      const softLbl = document.createElement('label');
      softLbl.className = 'a-check p-fit';
      const softChk = document.createElement('input');
      softChk.type = 'checkbox';
      softChk.checked = !!b.soft;
      softChk.addEventListener('change', () => { b.soft = softChk.checked; onModelChange(false); });
      softLbl.append(softChk, document.createTextNode('Soft purple tint'));

      topRow.append(makeField('Heading', hIn), makeField('Style', kindSel), softLbl);
      card.appendChild(topRow);

      const list = document.createElement('div');
      list.className = 'p-sublist';
      (b.items || []).forEach((it, ii) => {
        const row = document.createElement('div');
        row.className = 'p-subrow' + (b.kind === 'toc' ? ' is-3' : '');
        if (b.kind === 'toc') {
          const i1 = document.createElement('input'); i1.value = it.name; i1.placeholder = 'Section name';
          const i2 = document.createElement('input'); i2.value = it.href; i2.placeholder = '#anchor';
          const i3 = document.createElement('input'); i3.value = it.sub; i3.placeholder = 'Short subtitle';
          i1.addEventListener('input', () => { it.name = i1.value; onModelChange(false); });
          i2.addEventListener('input', () => { it.href = i2.value; onModelChange(false); });
          i3.addEventListener('input', () => { it.sub = i3.value; onModelChange(false); });
          row.append(i1, i2, i3);
        } else if (b.kind === 'dl') {
          const i1 = document.createElement('input'); i1.value = it.term; i1.placeholder = 'Term';
          const i2 = document.createElement('input'); i2.value = it.desc; i2.placeholder = 'Description';
          i1.addEventListener('input', () => { it.term = i1.value; onModelChange(false); });
          i2.addEventListener('input', () => { it.desc = i2.value; onModelChange(false); });
          row.append(i1, i2);
        } else {
          const i1 = document.createElement('input'); i1.value = it.label; i1.placeholder = 'Entry';
          const i2 = document.createElement('input'); i2.value = it.meta; i2.placeholder = 'Page 02 / Soon';
          i1.addEventListener('input', () => { it.label = i1.value; onModelChange(false); });
          i2.addEventListener('input', () => { it.meta = i2.value; onModelChange(false); });
          row.append(i1, i2);
        }
        const rm = document.createElement('button');
        rm.type = 'button'; rm.className = 'p-icon-btn is-danger'; rm.textContent = '✕';
        rm.addEventListener('click', () => { b.items.splice(ii, 1); onModelChange(true); });
        row.appendChild(rm);
        list.appendChild(row);
      });
      card.appendChild(list);

      const addRowBtn = document.createElement('button');
      addRowBtn.type = 'button';
      addRowBtn.className = 'a-btn a-btn-sm';
      addRowBtn.style.alignSelf = 'flex-start';
      addRowBtn.textContent = '+ Add item';
      addRowBtn.addEventListener('click', () => {
        if (b.kind === 'toc') b.items.push({ href: '#', num: pad2(b.items.length + 1), name: 'New section', sub: '' });
        else if (b.kind === 'dl') b.items.push({ term: 'Label', desc: 'Details…' });
        else b.items.push({ label: 'New entry', meta: 'Soon' });
        onModelChange(true);
      });
      card.appendChild(addRowBtn);
    }

    // ---- Margin Note
    else if (b.type === 'note') {
      const r = document.createElement('div');
      r.className = 'p-row';
      const lblIn = document.createElement('input');
      lblIn.value = b.label;
      lblIn.placeholder = 'Notebook Margin';
      lblIn.addEventListener('input', () => { b.label = lblIn.value; onModelChange(false); });
      r.appendChild(makeField('Label', lblIn));

      const ta = document.createElement('textarea');
      ta.rows = 2;
      ta.value = b.html;
      ta.addEventListener('input', () => { b.html = ta.value; onModelChange(false); });
      card.append(r, makeField('Note text', ta));
    }

    // ---- SVG Figure
    else if (b.type === 'figure') {
      const prev = document.createElement('div');
      prev.className = 'p-svg-preview';
      prev.innerHTML = b.svg;
      card.appendChild(prev);

      const r = document.createElement('div');
      r.className = 'p-row';
      const laySel = document.createElement('select');
      [
        ['mg-float-orbit', 'Float Right (curved orbit wrap)'],
        ['mg-float-chart-right', 'Float Right (ruled box)'],
        ['mg-float-chart-left', 'Float Left (ruled box)'],
      ].forEach(([cls, lbl]) => {
        const o = document.createElement('option');
        o.value = cls; o.textContent = lbl;
        if (b.layoutClass === cls) o.selected = true;
        laySel.appendChild(o);
      });
      laySel.addEventListener('change', () => { b.layoutClass = laySel.value; onModelChange(false); });

      const lblIn = document.createElement('input');
      lblIn.value = b.capLabel;
      lblIn.placeholder = 'Fig. 1 · Title';
      lblIn.addEventListener('input', () => { b.capLabel = lblIn.value; onModelChange(false); });

      r.append(makeField('Placement', laySel), makeField('Figure label', lblIn));

      const capIn = document.createElement('input');
      capIn.value = b.capHtml;
      capIn.placeholder = 'Caption text…';
      capIn.addEventListener('input', () => { b.capHtml = capIn.value; onModelChange(false); });

      const det = document.createElement('details');
      det.innerHTML = '<summary style="cursor:pointer;font-size:11.5px;color:var(--a-dim);">Edit SVG markup</summary>';
      const svgTa = document.createElement('textarea');
      svgTa.className = 'is-code';
      svgTa.value = b.svg;
      svgTa.addEventListener('input', () => {
        b.svg = svgTa.value;
        prev.innerHTML = b.svg;
        onModelChange(false);
      });
      det.appendChild(svgTa);

      card.append(r, makeField('Caption', capIn), det);
    }

    // ---- Companion Links
    else if (b.type === 'companion') {
      const hIn = document.createElement('input');
      hIn.value = b.heading;
      hIn.addEventListener('input', () => { b.heading = hIn.value; onModelChange(false); });
      card.appendChild(makeField('Strip heading', hIn));

      const list = document.createElement('div');
      list.className = 'p-sublist';
      (b.links || []).forEach((l, li) => {
        const row = document.createElement('div');
        row.className = 'p-subrow is-3';
        const i1 = document.createElement('input'); i1.value = l.title; i1.placeholder = 'Title';
        const i2 = document.createElement('input'); i2.value = l.tag; i2.placeholder = 'Category';
        const i3 = document.createElement('input'); i3.value = l.href; i3.placeholder = '../writing/';
        i1.addEventListener('input', () => { l.title = i1.value; onModelChange(false); });
        i2.addEventListener('input', () => { l.tag = i2.value; onModelChange(false); });
        i3.addEventListener('input', () => { l.href = i3.value; onModelChange(false); });
        const rm = document.createElement('button');
        rm.type = 'button'; rm.className = 'p-icon-btn is-danger'; rm.textContent = '✕';
        rm.addEventListener('click', () => { b.links.splice(li, 1); onModelChange(true); });
        row.append(i1, i2, i3, rm);
        list.appendChild(row);
      });
      card.appendChild(list);

      const addL = document.createElement('button');
      addL.type = 'button'; addL.className = 'a-btn a-btn-sm'; addL.style.alignSelf = 'flex-start';
      addL.textContent = '+ Add link';
      addL.addEventListener('click', () => {
        b.links.push({ title: 'New link', tag: 'Writing', href: '../writing/' });
        onModelChange(true);
      });
      card.appendChild(addL);
    }

    // ---- Raw HTML fallback
    else {
      const ta = document.createElement('textarea');
      ta.className = 'is-code';
      ta.value = b.html;
      ta.addEventListener('input', () => { b.html = ta.value; onModelChange(false); });
      card.appendChild(ta);
    }

    return card;
  }

  function renderEditor() {
    const p = pages[activeIdx];
    if (!p) return;
    updateWordCount();

    if (mode === 'html') {
      el.visualPane.hidden = true;
      el.addBar.hidden = true;
      el.htmlPane.hidden = false;
      el.htmlArea.value = serializeArticle(p, activeIdx, pages.length, false);
      return;
    }

    el.visualPane.hidden = false;
    el.addBar.hidden = false;
    el.htmlPane.hidden = true;

    const prevScroll = el.visualPane.scrollTop;
    el.visualPane.innerHTML = '';
    el.visualPane.appendChild(renderPageHeaderCard(p));
    p.blocks.forEach((b, bi) => el.visualPane.appendChild(renderBlockCard(p, b, bi)));
    el.visualPane.scrollTop = prevScroll;
  }

  function applyHtmlPaneToActivePage() {
    const raw = el.htmlArea.value.trim();
    if (!raw) return;
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    const art = doc.querySelector('article.mg-a4');
    if (art) {
      pages[activeIdx] = parseArticle(art, activeIdx);
      renderPageList();
    }
  }

  // ---------------------------------------------------------------- Live A4 Preview
  function onModelChange(rerenderCards) {
    markDirty(true);
    updateWordCount();
    if (rerenderCards) {
      renderPageList();
      renderEditor();
    }
    schedulePreview(160);
  }

  function schedulePreview(ms) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, ms);
  }

  function scrollPreviewToActivePage() {
    try {
      const p = pages[activeIdx];
      if (!p || !el.frame.contentDocument) return;
      const target = el.frame.contentDocument.getElementById(p.id);
      if (target) target.scrollIntoView({ behavior: 'instant', block: 'start' });
    } catch (_) {}
  }

  function flashEditorCard(selector) {
    if (mode !== 'visual') setMode('visual');
    const card = el.visualPane.querySelector(selector);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('is-flash');
    void card.offsetWidth;
    card.classList.add('is-flash');
    setTimeout(() => card.classList.remove('is-flash'), 1200);
    const firstInput = card.querySelector('textarea, input');
    if (firstInput) firstInput.focus({ preventScroll: true });
  }

  function renderPreview() {
    if (!pages.length) return;
    let prevScrollY = null;
    try {
      if (el.frame.contentWindow && el.frame.contentDocument && el.frame.contentDocument.body?.children.length) {
        prevScrollY = el.frame.contentWindow.scrollY;
      }
    } catch (_) {}

    const html = serializeFullDocument(true);
    el.frame.onload = () => {
      try {
        const doc = el.frame.contentDocument;
        const win = el.frame.contentWindow;
        if (!doc || !win) return;

        if (prevScrollY != null) win.scrollTo(0, prevScrollY);
        else scrollPreviewToActivePage();

        // Click any block in the live A4 preview to jump straight to its editor card
        doc.addEventListener('click', (e) => {
          const openerEl = e.target.closest('[data-p-opener]');
          if (openerEl) {
            e.preventDefault();
            const pi = Number(openerEl.dataset.pOpener);
            if (pi !== activeIdx) selectPage(pi);
            flashEditorCard('[data-card-kind="opener"]');
            return;
          }
          const blockEl = e.target.closest('[data-p-block]');
          if (blockEl) {
            e.preventDefault();
            const pi = Number(blockEl.dataset.pPage);
            const bi = Number(blockEl.dataset.pBlock);
            if (pi !== activeIdx) selectPage(pi);
            flashEditorCard(`[data-block-index="${bi}"]`);
          }
        });

        doc.addEventListener('keydown', (e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            save();
          }
        });
      } catch (_) {}
    };
    el.frame.srcdoc = html;
  }

  // ---------------------------------------------------------------- Actions
  function setMode(nextMode) {
    if (nextMode === mode) return;
    if (mode === 'html') applyHtmlPaneToActivePage();
    mode = nextMode;
    el.modeSeg.querySelectorAll('button').forEach(b => b.classList.toggle('is-on', b.dataset.pmode === mode));
    renderEditor();
  }
  el.modeSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pmode]');
    if (b) setMode(b.dataset.pmode);
  });

  el.htmlArea.addEventListener('input', () => {
    applyHtmlPaneToActivePage();
    markDirty(true);
    schedulePreview(280);
  });

  el.addBar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-add]');
    const p = pages[activeIdx];
    if (!btn || !p) return;
    const kind = btn.dataset.add;
    let blk;
    if (kind === 'paragraph') {
      blk = { type: 'paragraph', html: 'Write your paragraph here…', dropcap: p.blocks.length === 0, indent: p.blocks.length > 0, endMark: false };
    } else if (kind === 'subhead') {
      blk = { type: 'subhead', tag: 'h2', num: pad2(p.blocks.filter(x => x.type === 'subhead').length + 1), html: 'New <em>subheading</em>', noTopRule: false };
    } else if (kind === 'photo') {
      blk = { type: 'photo', src: assets.length ? `../assets/${assets[0]}` : '../assets/personal.jpg', alt: '', capLabel: 'Plate', capHtml: 'Caption for this photograph.' };
    } else if (kind === 'pullquote') {
      blk = { type: 'pullquote', quoteHtml: 'A line worth lingering on.', captionHtml: 'Vaibhav Tripathi &middot; Personal Notes' };
    } else if (kind === 'box') {
      blk = { type: 'box', kind: 'dl', soft: true, heading: 'Notes', headingTag: 'h3', ariaLabel: 'Editorial notes', items: [{ term: 'Theme', desc: 'Short observation.' }] };
    } else if (kind === 'note') {
      blk = { type: 'note', label: 'Notebook Margin', html: 'A brief margin note or reflection.' };
    } else {
      blk = { type: 'raw', html: '<p>Custom HTML block</p>' };
    }
    p.blocks.push(blk);
    onModelChange(true);
    setTimeout(() => flashEditorCard(`[data-block-index="${p.blocks.length - 1}"]`), 30);
  });

  el.newPage.addEventListener('click', () => {
    const rawTitle = prompt('Title for the new A4 Personal magazine page:', 'Untitled Page');
    if (rawTitle == null) return;
    const cleanTitle = rawTitle.trim() || 'Untitled Page';
    let baseId = slugify(cleanTitle);
    let id = baseId;
    let n = 2;
    while (pages.some(pg => pg.id === id)) id = `${baseId}-${n++}`;

    pages.push({
      id,
      headLeft: '<strong>Personal</strong> &middot; Notes',
      headRight: cleanTitle,
      hasOpener: true,
      kicker: `Page ${pad2(pages.length + 1)} · Personal Note`,
      titleTag: 'h2',
      titleHtml: esc(cleanTitle),
      standfirstHtml: 'A short opening line introducing this page.',
      blocks: [
        { type: 'paragraph', html: 'Start writing your story here…', dropcap: true, indent: false, endMark: true },
      ],
    });
    activeIdx = pages.length - 1;
    updateHashForPage();
    onModelChange(true);
    setTimeout(scrollPreviewToActivePage, 220);
  });

  el.syncToc.addEventListener('click', () => {
    const tocBlock = pages[0]?.blocks.find(b => b.type === 'box' && b.kind === 'toc');
    if (!tocBlock) {
      setStatus('No TOC box found on Page 01', 'bad');
      return;
    }
    const oldSubs = new Map((tocBlock.items || []).map(it => [it.href, it.sub]));
    tocBlock.items = pages.map((pg, i) => ({
      href: '#' + pg.id,
      num: pad2(i + 1),
      name: pageDisplayTitle(pg, i),
      sub: oldSubs.get('#' + pg.id) || (pg.kicker || '').split('·').pop()?.trim() || '',
    }));
    onModelChange(true);
    setStatus('Page 01 TOC synced with all pages', 'ok');
  });

  el.copyLink.addEventListener('click', async () => {
    const p = pages[activeIdx];
    if (!p) return;
    const url = `${location.origin}/personal/#${p.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setStatus(`Copied ${url}`, 'ok');
    } catch (_) {
      prompt('Deep link to this A4 page:', url);
    }
  });

  el.previewExpand.addEventListener('click', () => {
    const wide = el.shell.classList.toggle('is-preview-wide');
    el.previewExpand.textContent = wide ? 'Split view ⤡' : 'Wide ⤢';
  });

  async function loadPersonal(targetPageId) {
    try {
      const data = await api('GET', 'personal');
      hasApi = true;
      el.noServer.hidden = true;
      assets = data.assets || [];
      parseDocument(data.html);
      loaded = true;
      if (targetPageId) {
        const idx = pages.findIndex(p => p.id === targetPageId);
        if (idx >= 0) activeIdx = idx;
      }
      activeIdx = Math.max(0, Math.min(activeIdx, pages.length - 1));
      markDirty(false);
      setStatus(`Loaded ${pages.length} A4 pages`, '');
      updateHashForPage();
      renderPageList();
      renderEditor();
      renderPreview();
    } catch (e) {
      hasApi = false;
      el.noServer.hidden = false;
      syncSaveButtons();
      setStatus('Server offline — run python3 admin_server.py', 'bad');
    }
  }

  async function save() {
    if (saving || !pages.length) return;
    if (!hasApi) {
      setStatus('Server offline — run python3 admin_server.py', 'bad');
      return;
    }
    if (mode === 'html') applyHtmlPaneToActivePage();
    saving = true;
    syncSaveButtons();
    setStatus('Saving…', '');
    try {
      const fullHtml = serializeFullDocument(false);
      await api('PUT', 'personal', { html: fullHtml });
      saving = false;
      markDirty(false);
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus(`Saved personal/index.html at ${now}`, 'ok');
      el.save.textContent = 'Saved ✓';
      setTimeout(() => { if (!saving) syncSaveButtons(); }, 1200);
    } catch (e) {
      saving = false;
      syncSaveButtons();
      setStatus('Save failed: ' + e.message, 'bad');
    }
  }

  el.save.addEventListener('click', save);
  el.revert.addEventListener('click', () => {
    if (!dirty || confirm('Discard all unsaved changes and reload personal/index.html from disk?')) {
      loadPersonal(pages[activeIdx]?.id);
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && document.body.dataset.view === 'personal') {
      e.preventDefault();
      save();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------------------------------------------------------------- view hook + boot
  window.addEventListener('admin:view', (e) => {
    if (e.detail && e.detail.view === 'personal') {
      const target = e.detail.sub || pendingPageId;
      pendingPageId = null;
      if (!loaded) loadPersonal(target);
      else if (target) {
        const idx = pages.findIndex(p => p.id === target);
        if (idx >= 0) selectPage(idx);
      } else {
        updateHashForPage();
      }
    }
  });

  if (document.body.dataset.view === 'personal') {
    const h = location.hash || '';
    const sub = h.startsWith('#personal/') ? decodeURIComponent(h.slice('#personal/'.length)) : null;
    loadPersonal(sub);
  }
})();
