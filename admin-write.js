/* Write view — Markdown editor backed by admin_server.py's /api.
   Supports Essays, Book Chapters (Chapter -> Section -> Subsection), and Snippets.
   Kept separate from admin.js (Theme Lab) so neither depends on the other. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {
    seg: $('viewSeg'), brandTitle: $('brandTitle'), brandSub: $('brandSub'),
    shell: $('writeShell'), noServer: $('wNoServer'),
    essays: $('wEssays'), chapters: $('wChapters'), snippets: $('wSnippets'), filter: $('wFilter'),
    newEssay: $('wNewEssay'), newSnippet: $('wNewSnippet'), newChapter: $('wNewChapter'),
    empty: $('wEmpty'), form: $('wForm'),
    titleWrap: $('fTitleWrap'), title: $('fTitle'),
    titleHtml: $('fTitleHtml'), titleHtmlLabel: $('fTitleHtmlLabel'),
    slug: $('fSlug'), type: $('fType'),
    status: $('fStatus'), date: $('fDate'), pinned: $('fPinned'), featured: $('fFeatured'),
    lede: $('fLede'), ledeLabel: $('fLedeLabel'),
    tags: $('fTags'), externalUrl: $('fExternalUrl'), externalWrap: $('fExternalWrap'),
    bookFields: $('wBookFields'), bookCrumb: $('wBookCrumb'),
    chapter: $('fChapter'), chapterNum: $('fChapterNum'),
    section: $('fSection'), subsection: $('fSubsection'), topic: $('fTopic'), bookTitle: $('fBookTitle'),
    mdBar: $('wMdBar'), snippetHint: $('wSnippetHint'), body: $('fBody'),
    count: $('wCount'), save: $('wSave'), del: $('wDelete'), open: $('wOpen'), statusText: $('wStatus'),
    frame: $('wFrame'), previewState: $('wPreviewState'), previewExpand: $('wPreviewExpand'),
  };

  let posts = [];          // manifest
  let current = null;      // {slug, isNew}
  let dirty = false;
  let saving = false;
  let hasApi = false;
  let previewTimer = null;
  let slugTouched = false;
  let pendingSlug = null;

  // ---------------------------------------------------------------- view switch
  const personalShell = $('personalShell');

  function updateHash() {
    const view = document.body.dataset.view;
    if (view === 'personal') {
      if (!location.hash.startsWith('#personal')) history.replaceState(null, '', '#personal');
      return;
    }
    if (view !== 'write') {
      history.replaceState(null, '', location.pathname + location.search);
      return;
    }
    const target = current && current.slug && !current.isNew ? `#write/${current.slug}` : '#write';
    history.replaceState(null, '', target);
  }

  function setView(v, slugToOpen) {
    document.body.dataset.view = v;
    el.seg.querySelectorAll('button').forEach(b => b.classList.toggle('is-on', b.dataset.view === v));
    document.querySelectorAll('.a-top-actions').forEach(a => a.hidden = a.dataset.for !== v);
    el.shell.hidden = v !== 'write';
    if (personalShell) personalShell.hidden = v !== 'personal';
    if (v === 'write') {
      el.brandTitle.textContent = 'Writing';
      el.brandSub.textContent = 'content/ · markdown → static pages';
    } else if (v === 'personal') {
      el.brandTitle.textContent = 'Personal Magazine';
      el.brandSub.textContent = 'personal/index.html · linked A4 pages';
    } else {
      el.brandTitle.textContent = 'Theme Lab';
      el.brandSub.textContent = 'index.html · live preview';
    }
    if (v === 'write' && slugToOpen) pendingSlug = slugToOpen;
    if (v === 'personal' && slugToOpen) {
      history.replaceState(null, '', '#personal/' + encodeURIComponent(slugToOpen));
    } else {
      updateHash();
    }
    window.dispatchEvent(new CustomEvent('admin:view', { detail: { view: v, sub: slugToOpen || null } }));
    if (v === 'write') {
      if (!posts.length) loadList();
      else if (pendingSlug) { const s = pendingSlug; pendingSlug = null; openPost(s); }
    }
  }
  el.seg.addEventListener('click', e => { const b = e.target.closest('button'); if (b) setView(b.dataset.view); });

  // ---------------------------------------------------------------- api
  async function api(method, path, body) {
    const res = await fetch('/api/' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (!res.ok) throw new Error((data && data.error) || res.statusText || 'request failed');
    return data;
  }

  async function loadList() {
    try {
      const m = await api('GET', 'posts');
      posts = m.posts || [];
      hasApi = true;
      el.noServer.hidden = true;
    } catch (_) {
      hasApi = false;
      el.noServer.hidden = false;
      posts = [];
    }
    renderList();
    syncSaveBtn();
    if (pendingSlug && hasApi) {
      const target = pendingSlug;
      pendingSlug = null;
      if (posts.some(p => p.slug === target)) openPost(target);
    }
  }

  // ---------------------------------------------------------------- list
  function chapterDisplay(p) {
    const ch = (p.chapter || '').trim();
    const sec = (p.section || '').trim();
    const sub = (p.subsection || '').trim();
    const top = (p.topic || '').trim();
    const parts = [ch, sec, sub, top].filter(Boolean);
    const primary = parts[parts.length - 1] || p.title;
    const lineage = parts.slice(0, -1).join(' › ');
    return { primary, lineage };
  }

  function renderList() {
    const q = el.filter.value.trim().toLowerCase();
    const row = (p) => {
      const li = document.createElement('li');
      li.className = 'w-item' + (p.status === 'published' ? ' is-published' : '') + (current && current.slug === p.slug ? ' is-on' : '');
      const pin = `${p.featured ? '★ ' : ''}${p.pinned ? '📌' : ''}`;
      if (p.type === 'chapter') {
        const { primary, lineage } = chapterDisplay(p);
        li.innerHTML = `<span class="dot"></span><span class="t-wrap"><span class="t"></span>${lineage ? '<span class="t-sub"></span>' : ''}</span><span class="pin">${pin}</span>`;
        li.querySelector('.t').textContent = primary;
        if (lineage) li.querySelector('.t-sub').textContent = lineage;
        li.title = [p.chapter, p.section, p.subsection, p.topic].filter(Boolean).join(' › ') || p.slug;
      } else {
        li.innerHTML = `<span class="dot"></span><span class="t"></span><span class="pin">${pin}</span>`;
        li.querySelector('.t').textContent = p.title;
        li.title = p.slug;
      }
      li.addEventListener('click', () => openPost(p.slug));
      return li;
    };
    const matches = (p) => {
      if (!q) return true;
      const hay = [p.title, p.slug, p.chapter, p.section, p.subsection, p.topic].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(q);
    };
    for (const [type, ul] of [['essay', el.essays], ['chapter', el.chapters], ['snippet', el.snippets]]) {
      ul.replaceChildren(...posts.filter(p => p.type === type && matches(p)).map(row));
    }
  }
  el.filter.addEventListener('input', renderList);

  // ---------------------------------------------------------------- book hierarchy helpers
  function isChapter() { return el.type.value === 'chapter'; }

  function composedChapterTitle() {
    return [el.chapter.value.trim(), el.section.value.trim(), el.subsection.value.trim(), el.topic.value.trim()].filter(Boolean).join(' · ');
  }

  function updateBookCrumb() {
    const ch = el.chapter.value.trim();
    const chNum = el.chapterNum.value.trim();
    const sec = el.section.value.trim();
    const sub = el.subsection.value.trim();
    const top = el.topic.value.trim();
    const parts = [];
    if (ch || chNum) {
      const label = [chNum ? `Ch. ${chNum}` : '', ch].filter(Boolean).join(' · ');
      parts.push(`<span class="bc-ch"></span>`);
      el.bookCrumb.dataset.ch = label;
    }
    if (sec) parts.push(`<span class="bc-sec"></span>`);
    if (sub) parts.push(`<span class="bc-sub"></span>`);
    if (top) parts.push(`<span class="bc-top"></span>`);
    if (!parts.length) {
      el.bookCrumb.innerHTML = '<span>Chapter › Section › Subsection › Topic preview</span>';
      return;
    }
    el.bookCrumb.innerHTML = parts.join('<span class="bc-sep">›</span>');
    const nCh = el.bookCrumb.querySelector('.bc-ch');
    const nSec = el.bookCrumb.querySelector('.bc-sec');
    const nSub = el.bookCrumb.querySelector('.bc-sub');
    const nTop = el.bookCrumb.querySelector('.bc-top');
    if (nCh) nCh.textContent = el.bookCrumb.dataset.ch;
    if (nSec) nSec.textContent = sec;
    if (nSub) nSub.textContent = sub;
    if (nTop) nTop.textContent = top;
  }

  function syncTypeUI() {
    const chap = isChapter();
    const snip = el.type.value === 'snippet';
    el.bookFields.hidden = !chap;
    el.snippetHint.hidden = !snip;
    el.titleWrap.hidden = chap;
    el.title.required = !chap;
    el.chapter.required = chap;
    const breakBtn = el.mdBar.querySelector('[data-md="break"]');
    if (chap) {
      el.titleHtmlLabel.innerHTML = 'Heading emphasis <i>(optional — use &lt;em&gt;…&lt;/em&gt; on the main chapter/topic title)</i>';
      el.titleHtml.placeholder = 'e.g. Special <em>recruits</em>';
      el.ledeLabel.innerHTML = 'Epigraph <i>(optional italicized quote or note beneath the chapter heading)</i>';
      el.lede.placeholder = 'Optional epigraph or opening note…';
      el.body.placeholder = 'Begin writing the chapter… Use blank lines between paragraphs and --- for printed scene breaks.';
      if (breakBtn) { breakBtn.textContent = '✦ Break'; breakBtn.title = 'Insert printed scene break (✦ ✦ ✦)'; }
      updateBookCrumb();
    } else if (snip) {
      el.titleHtmlLabel.innerHTML = 'Title with emphasis <i>(optional — use &lt;em&gt;…&lt;/em&gt; for the yellow italic on the cover card)</i>';
      el.titleHtml.placeholder = 'e.g. Life and <em>Laughter</em>';
      el.ledeLabel.innerHTML = 'Lede <i>(optional subtitle on the cover card)</i>';
      el.lede.placeholder = '';
      el.body.placeholder = 'Line 1 on panel 1\nLine 2 (newline)\n\nBlank line stays on panel 1\n---\nThis starts panel 2…';
      if (breakBtn) { breakBtn.textContent = '▢ Next card'; breakBtn.title = 'Start a new carousel card (⌘Enter)'; }
    } else {
      el.titleHtmlLabel.innerHTML = 'Title with emphasis <i>(optional — use &lt;em&gt;…&lt;/em&gt; for the purple italic)</i>';
      el.titleHtml.placeholder = 'e.g. Life and <em>Laughter</em>';
      el.ledeLabel.innerHTML = 'Lede <i>(optional one-liner under the title)</i>';
      el.lede.placeholder = '';
      el.body.placeholder = 'Start writing…';
      if (breakBtn) { breakBtn.textContent = '✦ Break'; breakBtn.title = 'Insert horizontal divider (---)'; }
    }
    updateCount();
  }

  function maybeSplitHierarchyInput() {
    // Convenience: if user pastes "Other players -> Players in your circle -> Growing your circle -> Special recruits"
    // into Chapter field, auto-split into Chapter / Section / Subsection / Topic.
    const raw = el.chapter.value;
    if (!/\s*[*›>]\s*|\s*->\s*/.test(raw)) return;
    const parts = raw.split(/\s*(?:\*|->|›)\s*/).map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      el.chapter.value = parts[0] || '';
      el.section.value = parts[1] || '';
      if (parts[2]) el.subsection.value = parts[2];
      if (parts[3]) el.topic.value = parts.slice(3).join(' · ');
    }
  }

  // ---------------------------------------------------------------- editor
  function confirmDiscard() {
    return !dirty || confirm('You have unsaved changes. Discard them?');
  }

  function fill(p, body) {
    el.type.value = p.type || 'essay';
    el.title.value = p.title || '';
    el.chapter.value = p.chapter || '';
    el.chapterNum.value = p.chapter_num || '';
    el.section.value = p.section || '';
    el.subsection.value = p.subsection || '';
    el.topic.value = p.topic || '';
    el.bookTitle.value = p.book_title || '';
    el.titleHtml.value = p.title_html || '';
    el.slug.value = p.slug || '';
    el.status.value = p.status === 'published' ? 'published' : 'draft';
    el.date.value = p.date || new Date().toISOString().slice(0, 10);
    el.pinned.checked = !!p.pinned;
    el.featured.checked = !!p.featured;
    el.lede.value = p.lede || '';
    el.tags.value = Array.isArray(p.tags) ? p.tags.join(', ') : (p.tags || '');
    el.externalUrl.value = p.external_url || '';
    el.body.value = body || '';
    el.slug.readOnly = !current.isNew;
    el.slug.title = current.isNew ? '' : 'Slug is fixed once created (it is the public URL)';
    syncTypeUI();
  }

  async function openPost(slug) {
    if (!confirmDiscard()) return;
    try {
      const p = await api('GET', 'posts/' + slug);
      current = { slug, isNew: false };
      slugTouched = true;
      fill(p, p.body);
      showForm(true);
      el.open.href = p.href.startsWith('http') ? p.href : '/' + p.href;
      el.open.hidden = false;
      el.del.hidden = false;
      setDirty(false);
      updateHash();
      renderList();
      schedulePreview(0);
    } catch (e) { setStatus('Could not load: ' + e.message, 'bad'); }
  }

  function newPost(type) {
    if (!confirmDiscard()) return;
    current = { slug: '', isNew: true };
    slugTouched = false;
    fill({ type, status: 'draft', pinned: false }, '');
    showForm(true);
    el.open.hidden = true;
    el.del.hidden = true;
    setDirty(false);
    updateHash();
    renderList();
    (type === 'chapter' ? el.chapter : el.title).focus();
    schedulePreview(0);
  }
  el.newEssay.addEventListener('click', () => newPost('essay'));
  el.newSnippet.addEventListener('click', () => newPost('snippet'));
  el.newChapter.addEventListener('click', () => newPost('chapter'));

  function showForm(on) { el.form.hidden = !on; el.empty.hidden = on; }

  function syncSaveBtn() {
    const canSave = !!current && hasApi && !saving;
    el.save.disabled = !canSave;
    el.save.classList.toggle('is-clean', canSave && !dirty);
    if (!saving) {
      el.save.textContent = dirty ? 'Save ●' : 'Save';
    }
  }

  function setDirty(d) {
    dirty = d;
    syncSaveBtn();
    if (d) setStatus('Unsaved changes', 'dirty');
  }
  function setStatus(text, kind) {
    el.statusText.textContent = text;
    el.statusText.className = 'w-status' + (kind ? ' is-' + kind : '');
  }

  function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }

  function snippetCardBlocks(text) {
    // Split snippet markdown strictly on `---` lines, matching snippet.js
    return text
      .replace(/\r\n/g, '\n')
      .split(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/m)
      .map(s => s.trim())
      .filter(Boolean);
  }

  function cursorSnippetFrame() {
    if (el.type.value !== 'snippet') return null;
    const text = el.body.value;
    if (!text.trim()) return 0;
    const before = text.slice(0, el.body.selectionStart).replace(/\r\n/g, '\n');
    const parts = before.split(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/m);
    // Count non-empty panels before the current panel (frame 0 is cover)
    const prevPanels = parts.slice(0, -1).filter(s => s.trim()).length;
    return prevPanels + 1;
  }

  function updateCount() {
    const raw = el.body.value.trim();
    const words = (raw.match(/\S+/g) || []).length;
    if (!words) { el.count.textContent = ''; return; }
    const mins = Math.max(1, Math.round(words / 220));
    if (isChapter()) {
      const estPages = Math.max(1, Math.round(words / 260));
      el.count.textContent = `${words} words · ~${estPages} book ${estPages === 1 ? 'page' : 'pages'} · ~${mins} min`;
    } else if (el.type.value === 'snippet') {
      const contentCards = snippetCardBlocks(raw).length;
      el.count.textContent = `${words} words · ${contentCards} content ${contentCards === 1 ? 'card' : 'cards'} (${contentCards + 2} frames)`;
    } else {
      el.count.textContent = `${words} words · ~${mins} min`;
    }
  }

  el.type.addEventListener('change', () => {
    if (isChapter() && !el.chapter.value.trim() && el.title.value.trim()) {
      el.chapter.value = el.title.value.trim();
      maybeSplitHierarchyInput();
    } else if (!isChapter() && !el.title.value.trim()) {
      el.title.value = composedChapterTitle();
    }
    syncTypeUI();
    setDirty(true);
    schedulePreview(100);
  });

  function onFormEdit(e) {
    if (e.target === el.chapter) maybeSplitHierarchyInput();
    if (e.target === el.chapter || e.target === el.chapterNum || e.target === el.section || e.target === el.subsection || e.target === el.topic) {
      el.title.value = composedChapterTitle();
      updateBookCrumb();
      if (current && current.isNew && !slugTouched) {
        el.slug.value = slugify([el.chapter.value, el.section.value, el.subsection.value, el.topic.value].filter(Boolean).join(' '));
      }
    }
    if (e.target === el.title && current && current.isNew && !slugTouched) el.slug.value = slugify(el.title.value);
    if (e.target === el.slug) slugTouched = true;
    if (e.target === el.body) updateCount();
    setDirty(true);
    schedulePreview(e.target === el.body ? 350 : 150);
  }
  el.form.addEventListener('input', onFormEdit);
  el.form.addEventListener('change', onFormEdit);

  // Quick Markdown formatting buttons
  function insertMd(kind) {
    const ta = el.body;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const sel = ta.value.slice(start, end);
    let rep = '';
    let cursorOffset = 0;

    if (kind === 'italic') {
      rep = `*${sel || 'emphasis'}*`;
      cursorOffset = sel ? rep.length : 1;
    } else if (kind === 'h2') {
      const lead = start > 0 && ta.value[start - 1] !== '\n' ? '\n\n' : '';
      rep = `${lead}## ${sel || 'Subheading'}\n\n`;
      cursorOffset = rep.length;
    } else if (kind === 'quote') {
      const lead = start > 0 && ta.value[start - 1] !== '\n' ? '\n\n' : '';
      const q = (sel || 'Quoted passage').split('\n').map(l => '> ' + l).join('\n');
      rep = `${lead}${q}\n\n`;
      cursorOffset = rep.length;
    } else if (kind === 'break') {
      const lead = start === 0 ? '' : ta.value[start - 1] === '\n' ? (ta.value[start - 2] === '\n' ? '' : '\n') : '\n\n';
      rep = el.type.value === 'snippet' ? `${lead}---\n\n` : `${lead}---\n\n`;
      cursorOffset = rep.length;
    } else if (kind === 'mdash') {
      rep = '—';
      cursorOffset = 1;
    }

    ta.focus();
    ta.setRangeText(rep, start, end, 'end');
    if (kind === 'italic' && !sel) ta.setSelectionRange(start + 1, start + 1 + 'emphasis'.length);
    else ta.setSelectionRange(start + cursorOffset, start + cursorOffset);
    updateCount();
    setDirty(true);
    schedulePreview(180);
  }
  el.mdBar.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-md]');
    if (btn) insertMd(btn.dataset.md);
  });

  // ⌘Enter / Ctrl+Enter inside snippet body starts a new carousel card
  el.body.addEventListener('keydown', (e) => {
    if (el.type.value === 'snippet' && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      insertMd('break');
    }
  });

  // Clicking or moving cursor between snippet cards jumps the live preview to that card
  function syncPreviewToCursor() {
    if (el.type.value !== 'snippet') return;
    const target = cursorSnippetFrame();
    try {
      if (target != null && el.frame.contentWindow && typeof el.frame.contentWindow.__snippetSetFrame === 'function') {
        el.frame.contentWindow.__snippetSetFrame(target);
      }
    } catch (_) {}
  }
  el.body.addEventListener('click', syncPreviewToCursor);
  el.body.addEventListener('keyup', (e) => {
    if (/^(ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown)$/.test(e.key)) {
      syncPreviewToCursor();
    }
  });

  // Expand preview to inspect full 2-page hardbound spread
  el.previewExpand.addEventListener('click', () => {
    const wide = el.shell.classList.toggle('is-preview-wide');
    el.previewExpand.textContent = wide ? 'Split view ⤡' : 'Spread ⤢';
  });

  function payload() {
    const chap = isChapter();
    const out = {
      type: el.type.value,
      title: chap ? composedChapterTitle() : el.title.value.trim(),
      title_html: el.titleHtml.value.trim(),
      slug: el.slug.value.trim(),
      status: el.status.value,
      date: el.date.value,
      pinned: el.pinned.checked,
      featured: el.featured.checked,
      lede: el.lede.value.trim(),
      tags: el.tags.value.split(',').map(s => s.trim()).filter(Boolean),
      external_url: el.externalUrl.value.trim(),
      body: el.body.value,
    };
    if (chap) {
      out.chapter = el.chapter.value.trim();
      out.chapter_num = el.chapterNum.value.trim();
      out.section = el.section.value.trim();
      out.subsection = el.subsection.value.trim();
      out.topic = el.topic.value.trim();
      out.book_title = el.bookTitle.value.trim();
    }
    return out;
  }

  // ---------------------------------------------------------------- save / delete
  function validateBeforeSave(data) {
    if (data.type === 'chapter') {
      if (!data.chapter && !data.section && !data.subsection && !data.topic) {
        setStatus('Enter a chapter title before saving', 'bad');
        el.chapter.focus();
        return false;
      }
    } else if (!data.title) {
      setStatus('Enter a title before saving', 'bad');
      el.title.focus();
      return false;
    }
    if (current.isNew && data.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.slug)) {
      setStatus('Slug may only use lowercase a-z, 0-9, and single hyphens', 'bad');
      el.slug.focus();
      return false;
    }
    return true;
  }

  async function save() {
    if (!current || saving) return;
    if (!hasApi) {
      setStatus('Server offline — run python3 admin_server.py', 'bad');
      return;
    }
    const data = payload();
    if (!validateBeforeSave(data)) return;
    saving = true;
    el.save.textContent = 'Saving…';
    syncSaveBtn();
    setStatus('Saving…');
    try {
      let res;
      if (current.isNew) {
        res = await api('POST', 'posts', data);
        current = { slug: res.post.slug, isNew: false };
        el.slug.value = res.post.slug;
        el.slug.readOnly = true;
      } else {
        res = await api('PUT', 'posts/' + current.slug, data);
      }
      el.open.href = res.href.startsWith('http') ? res.href : '/' + res.href;
      el.open.hidden = false;
      el.del.hidden = false;
      saving = false;
      setDirty(false);
      updateHash();
      const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus(`Saved at ${now} · site rebuilt`, 'ok');
      el.save.textContent = 'Saved ✓';
      setTimeout(() => { if (!saving) syncSaveBtn(); }, 1200);
      await loadList();
      renderList();
    } catch (e) {
      saving = false;
      syncSaveBtn();
      setStatus('Save failed: ' + e.message, 'bad');
    }
  }
  el.save.addEventListener('click', save);
  el.form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && document.body.dataset.view === 'write') {
      e.preventDefault(); save();
    }
  });

  el.del.addEventListener('click', async () => {
    if (!current || current.isNew) return;
    const name = isChapter() ? composedChapterTitle() : el.title.value;
    if (!confirm(`Delete "${name}"? The page and its Markdown are removed from disk.`)) return;
    try {
      await api('DELETE', 'posts/' + current.slug);
      current = null; setDirty(false);
      showForm(false);
      el.open.hidden = true; el.del.hidden = true;
      el.frame.srcdoc = '';
      updateHash();
      setStatus('Deleted · site rebuilt', 'ok');
      await loadList();
    } catch (e) { setStatus('Delete failed: ' + e.message, 'bad'); }
  });

  // ---------------------------------------------------------------- preview
  function schedulePreview(ms) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, ms);
  }
  async function renderPreview() {
    if (!current) return;
    if (!hasApi) { el.previewState.textContent = 'needs admin_server.py'; return; }
    el.previewState.textContent = 'rendering…';
    try {
      const data = payload();
      if (!data.title) data.title = 'Untitled';
      const html = await api('POST', 'preview', data);
      // Preserve scroll position (essays), book page (chapters), or jump to cursor card (snippets)
      let prevScrollY = 0;
      let prevBookPage = null;
      let prevSnippetFrame = null;
      try {
        if (el.frame.contentWindow) {
          prevScrollY = el.frame.contentWindow.scrollY || 0;
          if (typeof el.frame.contentWindow.__bookGetPage === 'function') {
            prevBookPage = el.frame.contentWindow.__bookGetPage();
          }
          if (typeof el.frame.contentWindow.__snippetGetFrame === 'function') {
            prevSnippetFrame = el.frame.contentWindow.__snippetGetFrame();
          }
        }
      } catch (_) {}
      if (data.type === 'snippet' && document.activeElement === el.body) {
        prevSnippetFrame = cursorSnippetFrame();
      }

      el.frame.onload = () => {
        try {
          if (el.frame.contentDocument) {
            el.frame.contentDocument.addEventListener('keydown', (e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                save();
              }
            });
          }
          if (prevBookPage != null && typeof el.frame.contentWindow.__bookSetPage === 'function') {
            setTimeout(() => {
              try { el.frame.contentWindow.__bookSetPage(prevBookPage); } catch (_) {}
            }, 60);
          } else if (prevSnippetFrame != null && typeof el.frame.contentWindow.__snippetSetFrame === 'function') {
            setTimeout(() => {
              try { el.frame.contentWindow.__snippetSetFrame(prevSnippetFrame); } catch (_) {}
            }, 40);
          } else {
            el.frame.contentWindow.scrollTo(0, prevScrollY);
          }
        } catch (_) {}
      };
      el.frame.srcdoc = html;
      el.previewState.textContent = '';
    } catch (e) { el.previewState.textContent = 'preview error: ' + e.message; }
  }

  window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // ---------------------------------------------------------------- boot
  const h = location.hash || '';
  if (h === '#write' || h.startsWith('#write/')) {
    const slug = h.startsWith('#write/') ? decodeURIComponent(h.slice('#write/'.length)) : null;
    setView('write', slug);
  } else if (h === '#personal' || h.startsWith('#personal/')) {
    const pageId = h.startsWith('#personal/') ? decodeURIComponent(h.slice('#personal/'.length)) : null;
    setView('personal', pageId);
  } else {
    setView('theme');
  }
})();
