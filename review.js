// Kathacharya Review page (online, works without the studio PC).
// The review's secret token is in the address after "#", so it never reaches any server log.
// Talks to Supabase only through the review_* database functions (see ../supabase-setup.sql).
(function () {
  'use strict';

  const cfg = window.KD_REVIEWS || {};
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const token = (location.hash.match(/^#([0-9a-f]{32})$/) || [])[1] || '';
  const video = $('#video');

  let data = null; // { review, versions, comments, decisions }
  let version = null; // the version being watched
  let show = 'all';
  let replyTo = null; // comment id being replied to
  let frameNow = 0;

  // ---------- Talking to the database

  async function rpc(fn, args) {
    const res = await fetch(`${cfg.supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      // New-style keys (sb_publishable_…) go in "apikey" only; older anon keys also as a Bearer token.
      headers: { apikey: cfg.anonKey, ...(String(cfg.anonKey).startsWith('sb_') ? {} : { Authorization: `Bearer ${cfg.anonKey}` }), 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error((body && (body.message || body.error)) || `Something went wrong (${res.status}). Try again.`);
    return body;
  }

  // ---------- Small helpers

  let toastTimer;
  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('bad', Boolean(bad));
    t.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-on'), 3500);
  }
  function message(title, text) {
    $('#page').hidden = true;
    $('#messageTitle').textContent = title;
    $('#messageText').textContent = text;
    $('#message').hidden = false;
  }
  const lsGet = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
  function ago(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  // ---------- Frames and timecode

  const fps = () => Number(version?.fps) || 25;
  const tcBase = () => Math.round(fps()); // timecode counts whole frames per second (non-drop)
  function tcToFrames(tc) {
    const m = String(tc || '').match(/^(\d+):(\d+):(\d+)[:;](\d+)$/);
    if (!m) return 0;
    const b = tcBase();
    return ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * b + +m[4];
  }
  function framesToTc(f) {
    const b = tcBase();
    const total = Math.max(0, Math.round(f)) + tcToFrames(version?.start_tc);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(Math.floor(total / (b * 3600)))}:${p(Math.floor(total / (b * 60)) % 60)}:${p(Math.floor(total / b) % 60)}:${p(total % b)}`;
  }
  const timeToFrame = (t) => Math.max(0, Math.floor(t * fps() + 1e-3));
  const frameToTime = (f) => (f + 0.5) / fps(); // middle of the frame, so the browser shows that exact frame
  const lastFrame = () => Math.max(0, Math.floor((video.duration || Number(version?.duration) || 0) * fps()) - 1);

  function seekFrame(f) {
    f = Math.min(Math.max(0, f), lastFrame());
    video.pause();
    video.currentTime = frameToTime(f);
    setFrame(f);
  }

  function setFrame(f) {
    frameNow = f;
    const tc = framesToTc(f);
    $('#tc').textContent = tc;
    $('#tcOverlay').textContent = tc;
    $('#composerAt').textContent = tc;
    const d = video.duration || Number(version?.duration) || 0;
    const pos = d ? Math.min(1, video.currentTime / d) : 0;
    $('#scrubFill').style.width = `${pos * 100}%`;
    $('#scrubHead').style.left = `${pos * 100}%`;
    if (!scrubbing) $('#scrubInput').value = String(Math.round(pos * 1000));
  }

  // Follow the picture frame by frame where the browser can tell us (requestVideoFrameCallback).
  function watchFrames() {
    if (video.requestVideoFrameCallback) {
      const tick = (_now, meta) => {
        setFrame(timeToFrame(meta.mediaTime));
        video.requestVideoFrameCallback(tick);
      };
      video.requestVideoFrameCallback(tick);
    }
    video.addEventListener('timeupdate', () => { if (!video.requestVideoFrameCallback || video.paused) setFrame(timeToFrame(video.currentTime)); });
    video.addEventListener('seeked', () => setFrame(timeToFrame(video.currentTime)));
  }

  // ---------- Showing the review

  function versionComments() {
    return data.comments.filter((c) => c.version_id === version.id);
  }

  function render() {
    const r = data.review;
    document.title = `${r.title} · Review · Kathacharya`;
    $('#title').textContent = r.title;
    $('#project').textContent = r.project || '';
    const sel = $('#versionSelect');
    sel.innerHTML = '';
    for (const v of data.versions) {
      const o = document.createElement('option');
      o.value = v.id;
      o.textContent = `v${v.n}${v.label ? ` · ${v.label}` : ''}`;
      sel.appendChild(o);
    }
    sel.value = version.id;
    $('.version').hidden = data.versions.length < 2;
    renderDecision();
    renderComments();
    renderMarks();
    $('#composer').hidden = r.closed;
    $('#decision').querySelector('.decision-actions').hidden = r.closed;
  }

  function renderDecision() {
    const ds = data.decisions.filter((d) => d.version_id === version.id);
    const last = ds[ds.length - 1];
    const box = $('#decisionState');
    box.innerHTML = '';
    const status = $('#barStatus');
    if (data.review.closed) {
      box.textContent = 'This review is closed.';
      status.textContent = 'Closed';
      status.className = 'bar-status';
      return;
    }
    if (!last) {
      box.innerHTML = '<span class="label">Status</span><p>Waiting for feedback on this version.</p>';
      status.textContent = `v${version.n} · In review`;
      status.className = 'bar-status';
      return;
    }
    const ok = last.decision === 'approved';
    const p = document.createElement('p');
    p.className = ok ? 'ok' : 'warn';
    p.textContent = `${ok ? 'Approved' : 'Changes requested'} by ${last.author} · ${ago(last.created_at)}`;
    const lab = document.createElement('span');
    lab.className = 'label';
    lab.textContent = 'Status';
    box.append(lab, p);
    if (last.note) {
      const n = document.createElement('p');
      n.className = 'note';
      n.textContent = `“${last.note}”`;
      box.appendChild(n);
    }
    status.textContent = `v${version.n} · ${ok ? 'Approved' : 'Changes requested'}`;
    status.className = `bar-status ${ok ? 'ok' : 'warn'}`;
  }

  function renderComments() {
    const all = versionComments();
    const top = all.filter((c) => !c.parent_id).sort((a, b) => (a.frame ?? 1e12) - (b.frame ?? 1e12) || a.created_at.localeCompare(b.created_at));
    const open = top.filter((c) => !c.done).length;
    $('#commentCount').textContent = top.length ? `${top.length} comment${top.length === 1 ? '' : 's'} · ${open} to do` : 'Comments';
    const shown = top.filter((c) => (show === 'all' ? true : show === 'open' ? !c.done : c.done));
    const list = $('#comments');
    list.innerHTML = '';
    if (!shown.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = top.length ? 'Nothing here.' : 'No comments yet. Pause on a moment and write what should change.';
      list.appendChild(li);
      return;
    }
    for (const c of shown) {
      const li = document.createElement('li');
      li.className = `comment${c.done ? ' is-done' : ''}`;
      li.dataset.id = c.id;
      const head = document.createElement('div');
      head.className = 'c-head';
      if (c.frame != null) {
        const tc = document.createElement('button');
        tc.type = 'button';
        tc.className = 'c-tc';
        tc.dataset.frame = String(c.frame);
        tc.textContent = framesToTc(c.frame);
        tc.title = 'Go to this frame';
        head.appendChild(tc);
      }
      const who = document.createElement('span');
      who.className = 'c-who';
      who.textContent = c.author;
      const when = document.createElement('span');
      when.className = 'c-when';
      when.textContent = ago(c.created_at);
      const done = document.createElement('label');
      done.className = 'c-done';
      done.innerHTML = '<input type="checkbox"><span>Done</span>';
      done.querySelector('input').checked = c.done;
      done.querySelector('input').dataset.id = c.id;
      head.append(who, when, done);
      const body = document.createElement('p');
      body.className = 'c-body';
      body.textContent = c.body;
      li.append(head, body);
      const replies = all.filter((x) => x.parent_id === c.id);
      if (replies.length) {
        const ul = document.createElement('ul');
        ul.className = 'replies';
        for (const r of replies) {
          const rl = document.createElement('li');
          const rh = document.createElement('div');
          rh.className = 'c-head';
          const rw = document.createElement('span');
          rw.className = 'c-who';
          rw.textContent = r.author;
          const rt = document.createElement('span');
          rt.className = 'c-when';
          rt.textContent = ago(r.created_at);
          rh.append(rw, rt);
          const rb = document.createElement('p');
          rb.className = 'c-body';
          rb.textContent = r.body;
          rl.append(rh, rb);
          ul.appendChild(rl);
        }
        li.appendChild(ul);
      }
      if (!data.review.closed) {
        const reply = document.createElement('button');
        reply.type = 'button';
        reply.className = 'c-reply';
        reply.dataset.id = c.id;
        reply.textContent = replyTo === c.id ? 'Cancel reply' : 'Reply';
        li.appendChild(reply);
        if (replyTo === c.id) {
          const f = document.createElement('form');
          f.className = 'reply-form';
          f.innerHTML = '<textarea rows="2" maxlength="4000" placeholder="Write a reply" required></textarea><button class="btn solid small" type="submit">Reply</button>';
          f.dataset.id = c.id;
          li.appendChild(f);
          setTimeout(() => f.querySelector('textarea').focus());
        }
      }
      list.appendChild(li);
    }
  }

  // Dots on the scrub bar where comments are.
  function renderMarks() {
    const box = $('#scrubMarks');
    box.innerHTML = '';
    const total = lastFrame() + 1;
    if (!total) return;
    for (const c of versionComments()) {
      if (c.parent_id || c.frame == null) continue;
      const m = document.createElement('button');
      m.type = 'button';
      m.className = `mark${c.done ? ' is-done' : ''}`;
      m.style.left = `${Math.min(100, (c.frame / total) * 100)}%`;
      m.dataset.frame = String(c.frame);
      m.title = `${framesToTc(c.frame)} · ${c.author}: ${c.body.slice(0, 80)}`;
      m.setAttribute('aria-label', `Comment at ${framesToTc(c.frame)}`);
      box.appendChild(m);
    }
  }

  function loadVersion(v, keepTime) {
    const t = keepTime ? video.currentTime : 0;
    version = v;
    // Shape the player straight away from what the dashboard stored (before the video has loaded).
    if (v.width && v.height) $('#player').style.setProperty('--ar', String(v.width / v.height));
    video.src = v.video_url;
    video.load();
    video.addEventListener('loadedmetadata', function once() {
      video.removeEventListener('loadedmetadata', once);
      if (t) video.currentTime = Math.min(t, video.duration - 0.05);
      if (video.videoWidth && video.videoHeight) $('#player').style.setProperty('--ar', String(video.videoWidth / video.videoHeight));
      $('#tcDur').textContent = `/ ${framesToTc(lastFrame())}`;
      renderMarks();
      setFrame(timeToFrame(video.currentTime));
    });
    render();
  }

  async function refresh(quiet) {
    const fresh = await rpc('review_get', { p_token: token });
    if (!fresh) throw new Error('missing');
    data = fresh;
    const same = version && data.versions.find((v) => v.id === version.id);
    if (!version || !same) {
      loadVersion(data.versions[data.versions.length - 1], false);
    } else {
      version = same;
      render();
    }
    if (!quiet) $('#page').hidden = false;
  }

  // ---------- Actions

  function author() {
    const n = $('#authorName').value.trim();
    if (n) lsSet('kdr.name', n);
    return n;
  }

  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = author();
    const body = $('#commentBody').value.trim();
    if (!name) return $('#authorName').focus();
    if (!body) return $('#commentBody').focus();
    const btn = $('#postBtn');
    btn.disabled = true;
    try {
      await rpc('review_comment', { p_token: token, p_version: version.id, p_frame: frameNow, p_author: name, p_body: body, p_parent: null, p_drawing: null });
      $('#commentBody').value = '';
      await refresh(true);
      toast(`Comment added at ${framesToTc(frameNow)}.`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });
  $('#commentBody').addEventListener('focus', () => video.pause());
  // On touch screens Enter is a new line (the Post button posts); with a keyboard, Enter posts.
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch) {
    $('#commentBody').placeholder = 'What should change at this moment?';
    $('.hint').textContent = 'The video pauses while you type, so the comment lands on this exact frame.';
  }
  $('#commentBody').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !touch) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });

  $('#comments').addEventListener('click', (e) => {
    const tc = e.target.closest('.c-tc');
    if (tc) return seekFrame(Number(tc.dataset.frame));
    const rb = e.target.closest('.c-reply');
    if (rb) {
      replyTo = replyTo === rb.dataset.id ? null : rb.dataset.id;
      renderComments();
    }
  });
  $('#comments').addEventListener('change', async (e) => {
    if (!e.target.matches('.c-done input')) return;
    const id = e.target.dataset.id;
    const done = e.target.checked;
    try {
      await rpc('review_set_done', { p_token: token, p_comment: id, p_done: done });
      const c = data.comments.find((x) => x.id === id);
      if (c) c.done = done;
      renderComments();
      renderMarks();
    } catch (err) {
      e.target.checked = !done;
      toast(err.message, true);
    }
  });
  $('#comments').addEventListener('submit', async (e) => {
    if (!e.target.matches('.reply-form')) return;
    e.preventDefault();
    const name = author();
    if (!name) {
      toast('Type your name first (under the video).', true);
      return $('#authorName').focus();
    }
    const body = e.target.querySelector('textarea').value.trim();
    if (!body) return;
    const parent = data.comments.find((c) => c.id === e.target.dataset.id);
    try {
      await rpc('review_comment', { p_token: token, p_version: version.id, p_frame: parent?.frame ?? null, p_author: name, p_body: body, p_parent: e.target.dataset.id, p_drawing: null });
      replyTo = null;
      await refresh(true);
    } catch (err) {
      toast(err.message, true);
    }
  });
  $$('.seg-btn').forEach((b) => b.addEventListener('click', () => {
    show = b.dataset.show;
    $$('.seg-btn').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderComments();
  }));
  $('#scrubMarks').addEventListener('click', (e) => {
    const m = e.target.closest('.mark');
    if (m) seekFrame(Number(m.dataset.frame));
  });

  // Approve / Request changes
  let deciding = null;
  function decide(kind) {
    deciding = kind;
    $('#decideTitle').textContent = kind === 'approved' ? `Approve v${version.n}?` : `Request changes to v${version.n}?`;
    $('#decideOk').textContent = kind === 'approved' ? 'Approve' : 'Request changes';
    $('#decideName').value = $('#authorName').value || lsGet('kdr.name');
    $('#decideNote').value = '';
    $('#decideDialog').showModal();
  }
  $('#approveBtn').addEventListener('click', () => decide('approved'));
  $('#changesBtn').addEventListener('click', () => decide('changes'));
  $('#decideDialog').addEventListener('close', async () => {
    if ($('#decideDialog').returnValue !== 'ok') return;
    const name = $('#decideName').value.trim();
    if (!name) return toast('Type your name to record the decision.', true);
    lsSet('kdr.name', name);
    $('#authorName').value = name;
    try {
      await rpc('review_decide', { p_token: token, p_version: version.id, p_author: name, p_decision: deciding, p_note: $('#decideNote').value.trim() || null });
      await refresh(true);
      toast(deciding === 'approved' ? 'Approved. Thank you!' : 'Sent. The team will see your comments and note.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ---------- Player controls

  let scrubbing = false;
  function togglePlay() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }
  video.addEventListener('play', () => $('#player').classList.add('is-playing'));
  video.addEventListener('pause', () => $('#player').classList.remove('is-playing'));
  video.addEventListener('click', togglePlay);
  $('#bigPlay').addEventListener('click', togglePlay);
  $('#playBtn').addEventListener('click', togglePlay);
  $('#prevFrame').addEventListener('click', () => seekFrame(frameNow - 1));
  $('#nextFrame').addEventListener('click', () => seekFrame(frameNow + 1));
  $('#muteBtn').addEventListener('click', () => {
    video.muted = !video.muted;
    $('#muteBtn').classList.toggle('is-muted', video.muted);
  });
  $('#fullBtn').addEventListener('click', () => {
    const el = $('#player');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  });
  const scrub = $('#scrubInput');
  scrub.addEventListener('input', () => {
    scrubbing = true;
    const d = video.duration || 0;
    if (d) video.currentTime = (Number(scrub.value) / 1000) * d;
  });
  scrub.addEventListener('change', () => {
    scrubbing = false;
    seekFrame(timeToFrame(video.currentTime));
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, select, dialog')) return;
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); seekFrame(frameNow - (e.shiftKey ? Math.round(fps()) : 1)); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seekFrame(frameNow + (e.shiftKey ? Math.round(fps()) : 1)); }
    else if (e.key === 'c') { e.preventDefault(); video.pause(); $('#commentBody').focus(); }
  });

  $('#versionSelect').addEventListener('change', (e) => {
    const v = data.versions.find((x) => x.id === e.target.value);
    if (v) loadVersion(v, false);
  });

  // ---------- Start

  $('#authorName').value = lsGet('kdr.name');
  watchFrames();

  (async () => {
    if (!cfg.supabaseUrl || !cfg.anonKey) return message('Not set up yet', 'This review page is not connected to its database yet.');
    if (!token) return message('Link not complete', 'This review link is missing its code. Ask the person who sent it for the full link.');
    try {
      await refresh(false);
      if (!data.versions.length) return message('Nothing to watch yet', 'The video for this review has not been uploaded yet.');
    } catch (err) {
      return message('Review not found', err.message === 'missing' ? 'This link is not valid any more. Ask the person who sent it for a new one.' : err.message);
    }
    // Pick up comments from other people every 30 seconds while the page is open (not while typing).
    setInterval(() => {
      if (document.visibilityState !== 'visible' || document.activeElement?.closest('textarea, input, dialog')) return;
      refresh(true).catch(() => {});
    }, 30000);
  })();
})();
