/* ==================================================================
   snippet.js — Instagram-style carousel engine for Snippets.
   Splits semantic snippet HTML into punchy frames (max 1-2 sentences
   per frame, or explicit `---` breaks), loading additional frames
   progressively as the reader clicks or swipes right.
================================================================== */
(() => {
  'use strict';

  const stage = document.getElementById('snStage');
  const source = document.getElementById('snSource');
  const track = document.getElementById('snTrack');
  const progress = document.getElementById('snProgress');
  const dotsBar = document.getElementById('snDots');
  const counterPill = document.getElementById('snCounter');
  const prevBtn = document.getElementById('snPrev');
  const nextBtn = document.getElementById('snNext');
  const modeBtn = document.getElementById('snModeToggle');
  if (!stage || !source || !track) return;

  const meta = {
    slug: stage.dataset.slug || 'snippet',
    num: stage.dataset.num || '01',
    title: stage.dataset.title || '',
    status: stage.dataset.status || 'draft',
    dateNice: stage.dataset.dateNice || '',
    prevHref: stage.dataset.prevHref || '',
    prevTitle: stage.dataset.prevTitle || '',
    nextHref: stage.dataset.nextHref || '',
    nextTitle: stage.dataset.nextTitle || '',
    backHref: stage.dataset.backHref || '../#snippets',
  };

  const SS_FRAME = 'vt-snippet-frame:' + meta.slug;

  let frames = [];         // logical slide descriptors
  let loadedCount = 0;     // how many frames are currently mounted in the DOM track
  let activeIndex = 0;
  let scrollTimer = null;

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function saveFrame(idx) {
    try { sessionStorage.setItem(SS_FRAME, String(idx)); } catch (_) {}
  }

  function loadSavedFrame() {
    try {
      const n = parseInt(sessionStorage.getItem(SS_FRAME), 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch (_) { return 0; }
  }

  // ------------------------------------------------------------------
  // Frame Builder (ONLY `---` (<hr>) moves to the next carousel panel;
  // newlines and blank lines stay on the current panel as written)
  // ------------------------------------------------------------------
  function buildFrames() {
    const out = [];
    const titleNode = source.querySelector('.sn-src-title');
    const ledeNode = source.querySelector('.sn-src-lede');
    const bodyNode = source.querySelector('.sn-src-body');
    const blocks = bodyNode ? [...bodyNode.children] : [];
    const isEmpty = blocks.length === 0 || (blocks.length === 1 && blocks[0].classList.contains('placeholder'));

    // Frame 0: Cover card
    out.push({
      kind: 'cover',
      titleHtml: titleNode ? titleNode.innerHTML : esc(meta.title),
      ledeHtml: ledeNode ? ledeNode.innerHTML : '',
      isEmpty,
    });

    if (isEmpty) {
      return out;
    }

    // Group elements strictly by `<hr>` (`---` on its own line)
    const groups = [];
    let currentGroup = [];
    for (const el of blocks) {
      if (el.tagName === 'HR') {
        groups.push(currentGroup);
        currentGroup = [];
      } else {
        currentGroup.push(el);
      }
    }
    groups.push(currentGroup);

    for (const grp of groups) {
      // Trim accidental leading/trailing blank spacer paragraphs at card edges
      let start = 0;
      let end = grp.length;
      while (start < end && grp[start].classList.contains('sn-blank')) start++;
      while (end > start && grp[end - 1].classList.contains('sn-blank')) end--;
      const slice = grp.slice(start, end);
      if (!slice.length) continue;

      if (slice.length === 1) {
        const only = slice[0];
        if (only.tagName === 'BLOCKQUOTE') {
          out.push({ kind: 'quote', html: only.outerHTML });
          continue;
        }
        if (only.tagName === 'IMG') {
          out.push({ kind: 'media', el: only.cloneNode(true) });
          continue;
        }
        if (only.tagName === 'P' && only.children.length === 1 && only.children[0].tagName === 'IMG' && !(only.textContent || '').trim()) {
          out.push({ kind: 'media', el: only.children[0].cloneNode(true) });
          continue;
        }
      }

      out.push({ kind: 'prose', html: slice.map(el => el.outerHTML).join('') });
    }

    // Final Outro / Up-Next card
    if (out.length > 1) {
      out.push({ kind: 'outro' });
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Render Individual Card DOM
  // ------------------------------------------------------------------
  function createCardEl(frame, index, total) {
    const card = document.createElement('section');
    card.className = `sn-card sn-card-${frame.kind} is-fresh`;
    card.setAttribute('role', 'group');
    card.setAttribute('aria-roledescription', 'slide');
    card.setAttribute('aria-label', `Frame ${index + 1} of ${total}`);
    card.dataset.index = String(index);

    const hasNext = index < total - 1;
    const sigHtml = `
      <div class="sn-sig">
        <span class="sn-sig-kind">SNIPPET</span>
        <span class="sn-sig-url">vaibhavtripathi.github.io</span>
      </div>`;

    if (frame.kind === 'cover') {
      const cue = hasNext
        ? `<span class="sn-swipe-cue">Swipe or click <span class="sn-cue-arrow" aria-hidden="true">&rarr;</span></span>`
        : '';
      card.innerHTML = `
        <div class="sn-card-top"></div>
        <div class="sn-card-center">
          <h1 class="sn-cover-title">${frame.titleHtml}</h1>
          ${frame.ledeHtml ? `<p class="sn-cover-lede">${frame.ledeHtml}</p>` : ''}
        </div>
        <div class="sn-card-foot">
          ${sigHtml}
          ${cue}
        </div>`;
      return card;
    }

    if (frame.kind === 'outro') {
      const links = [];
      if (meta.nextHref) {
        links.push(`<a class="sn-outro-link" href="${esc(meta.nextHref)}"><small>Next snippet &rarr;</small><strong>${esc(meta.nextTitle)}</strong></a>`);
      }
      if (meta.prevHref) {
        links.push(`<a class="sn-outro-link" href="${esc(meta.prevHref)}"><small>&larr; Previous snippet</small><strong>${esc(meta.prevTitle)}</strong></a>`);
      }
      card.innerHTML = `
        <div class="sn-card-top">
          <span class="sn-eyebrow"><span class="sn-sec-mark">&#10022;</span> End of snippet</span>
        </div>
        <div class="sn-card-center">
          <h2 class="sn-outro-heading">Keep <em>exploring</em>.</h2>
          <div class="sn-outro-links">${links.join('')}</div>
        </div>
        <div class="sn-card-foot">
          <a href="${esc(meta.backHref)}">All snippets &rarr;</a>
          <button type="button" class="sn-replay-btn" data-replay>Replay &circlearrowleft;</button>
        </div>`;
      return card;
    }

    if (frame.kind === 'quote') {
      const cue = hasNext
        ? `<span class="sn-swipe-cue">${index === total - 2 ? 'Finish' : 'Next'} <span class="sn-cue-arrow" aria-hidden="true">&rarr;</span></span>`
        : '';
      card.innerHTML = `
        <div class="sn-card-top">
          <span class="sn-eyebrow"><span class="sn-sec-mark">&sect;</span> ${esc(meta.title)}</span>
        </div>
        <div class="sn-card-center">
          <div class="sn-quote-mark" aria-hidden="true">&ldquo;</div>
          <div class="sn-frame-body">${frame.html}</div>
        </div>
        <div class="sn-card-foot">
          ${sigHtml}
          ${cue}
        </div>`;
      return card;
    }

    if (frame.kind === 'media') {
      const alt = frame.el.getAttribute('alt') || '';
      const cue = hasNext
        ? `<span class="sn-swipe-cue">${index === total - 2 ? 'Finish' : 'Next'} <span class="sn-cue-arrow" aria-hidden="true">&rarr;</span></span>`
        : '';
      card.innerHTML = `
        <div class="sn-card-top">
          <span class="sn-eyebrow"><span class="sn-sec-mark">&sect;</span> ${esc(meta.title)}</span>
        </div>
        <div class="sn-card-center"></div>
        <div class="sn-card-foot">
          ${sigHtml}
          ${cue}
        </div>`;
      const center = card.querySelector('.sn-card-center');
      center.appendChild(frame.el);
      if (alt) {
        const cap = document.createElement('p');
        cap.className = 'sn-media-caption';
        cap.textContent = alt;
        center.appendChild(cap);
      }
      return card;
    }

    // Standard prose frame (1-2 sentences)
    const isLastProse = index === total - 2 && frames[total - 1].kind === 'outro';
    const cue = hasNext
      ? `<span class="sn-swipe-cue">${isLastProse ? 'Up next' : 'Next'} <span class="sn-cue-arrow" aria-hidden="true">&rarr;</span></span>`
      : '';
    card.innerHTML = `
      <div class="sn-card-top">
        <span class="sn-eyebrow"><span class="sn-sec-mark">&sect;</span> ${esc(meta.title)}</span>
      </div>
      <div class="sn-card-center">
        <div class="sn-frame-body">${frame.html}</div>
      </div>
      <div class="sn-card-foot">
        ${sigHtml}
        ${cue}
      </div>`;
    return card;
  }

  // ------------------------------------------------------------------
  // Progressive Frame Loader (loads next frame on demand as user advances)
  // ------------------------------------------------------------------
  function ensureLoadedThrough(targetIndex) {
    // Always keep targetIndex + 1 prepped so native touch swipe right works smoothly!
    const needed = Math.min(frames.length, targetIndex + 2);
    while (loadedCount < needed) {
      const card = createCardEl(frames[loadedCount], loadedCount, frames.length);
      track.appendChild(card);
      loadedCount++;
    }
  }

  function renderChrome() {
    const total = frames.length;
    if (progress) {
      progress.hidden = total <= 1;
      progress.replaceChildren(...frames.map((_, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sn-seg';
        b.setAttribute('aria-label', `Go to frame ${i + 1} of ${total}`);
        b.addEventListener('click', () => goTo(i));
        return b;
      }));
    }
    if (dotsBar) {
      dotsBar.hidden = total <= 1;
      dotsBar.replaceChildren(...frames.map((_, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sn-dot';
        b.setAttribute('aria-label', `Frame ${i + 1}`);
        b.addEventListener('click', () => goTo(i));
        return b;
      }));
    }
  }

  function syncUI() {
    const total = frames.length;
    if (counterPill) {
      counterPill.hidden = total <= 1;
      counterPill.textContent = `${activeIndex + 1} / ${total}`;
    }
    if (prevBtn) prevBtn.disabled = activeIndex <= 0;
    if (nextBtn) nextBtn.disabled = activeIndex >= total - 1;

    if (progress) {
      [...progress.children].forEach((seg, i) => {
        seg.classList.toggle('is-active', i === activeIndex);
        seg.classList.toggle('is-seen', i < activeIndex);
      });
    }
    if (dotsBar) {
      [...dotsBar.children].forEach((dot, i) => {
        dot.classList.toggle('is-active', i === activeIndex);
      });
    }
    saveFrame(activeIndex);
  }

  function goTo(index, instant) {
    const target = Math.max(0, Math.min(index, frames.length - 1));
    ensureLoadedThrough(target);
    activeIndex = target;
    const card = track.children[target];
    if (card) {
      track.scrollTo({
        left: card.offsetLeft,
        behavior: instant ? 'instant' : 'smooth',
      });
    }
    syncUI();
  }

  function go(delta) {
    goTo(activeIndex + delta, false);
  }

  // ------------------------------------------------------------------
  // Interactions: scroll-snap sync, click card, arrows, keyboard, read-all
  // ------------------------------------------------------------------
  track.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const w = track.clientWidth || 1;
      const idx = Math.round(track.scrollLeft / w);
      if (idx !== activeIndex && idx >= 0 && idx < frames.length) {
        activeIndex = idx;
        ensureLoadedThrough(activeIndex);
        syncUI();
      }
    }, 55);
  }, { passive: true });

  // Click card to advance (right 70% advances, left 30% goes back; ignore links/buttons/selection)
  track.addEventListener('click', (e) => {
    if (e.target.closest('[data-replay]')) {
      goTo(0, false);
      return;
    }
    if (e.target.closest('a, button')) return;
    const card = e.target.closest('.sn-card');
    if (!card || card.classList.contains('sn-card-outro')) return;
    const sel = window.getSelection();
    if (sel && String(sel).trim()) return;

    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 0.28 && activeIndex > 0) go(-1);
    else if (activeIndex < frames.length - 1) go(1);
  });

  if (prevBtn) prevBtn.addEventListener('click', () => go(-1));
  if (nextBtn) nextBtn.addEventListener('click', () => go(1));

  document.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('sn-read-all')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
  });

  if (modeBtn) {
    modeBtn.addEventListener('click', () => {
      const flat = document.body.classList.toggle('sn-read-all');
      modeBtn.textContent = flat ? 'Carousel' : 'Read all';
      if (!flat) {
        requestAnimationFrame(() => goTo(activeIndex, true));
      }
    });
  }

  // Keep snapped cleanly on resize
  window.addEventListener('resize', () => {
    if (!document.body.classList.contains('sn-read-all')) {
      const card = track.children[activeIndex];
      if (card) track.scrollTo({ left: card.offsetLeft, behavior: 'instant' });
    }
  });

  // Admin preview hooks
  window.__snippetGetFrame = () => activeIndex;
  window.__snippetSetFrame = (n) => goTo(n, true);

  // Boot
  frames = buildFrames();
  renderChrome();
  document.body.classList.add('sn-ready');
  const startIdx = Math.min(loadSavedFrame(), Math.max(0, frames.length - 1));
  ensureLoadedThrough(startIdx);
  if (startIdx > 0) {
    requestAnimationFrame(() => goTo(startIdx, true));
  } else {
    syncUI();
  }
})();
