import { escapeHtml } from "../core/markdown.js";
import type { SiteConfig } from "../core/schema.js";

/**
 * Renders the zero-editor GalleyCMS Authoring Console UI.
 * Strictly read/inspect/preview/diff/check/review/lifecycle — NO WYSIWYG editor, NO form builder.
 */
export function renderAuthoringConsoleHtml(options: {
  readonly basePath: string;
  readonly site: SiteConfig;
  readonly actorName: string;
}): string {
  const basePath = options.basePath.replace(/\/+$/, "");
  const siteName = escapeHtml(options.site.name);
  const accent = escapeHtml(options.site.brandColor ?? "#0f766e");
  const actorName = escapeHtml(options.actorName);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>GalleyCMS · ${siteName}</title>
  <style>
    :root {
      --bg: #f8fafc; --panel: #ffffff; --ink: #0f172a; --muted: #64748b;
      --border: #e2e8f0; --accent: ${accent}; --accent-soft: #f0fdfa;
      --ok: #15803d; --warn: #b45309; --fail: #b91c1c;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; background: var(--bg); color: var(--ink); font-size: 14px; }
    .shell { display: grid; grid-template-columns: 240px 320px 1fr; height: 100vh; overflow: hidden; }
    .nav { background: #0f172a; color: #e2e8f0; padding: 18px 14px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; }
    .brand { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px; }
    .brand strong { font-size: 15px; letter-spacing: -0.01em; color: #ffffff; }
    .brand span { font-size: 11px; background: rgba(94,234,212,0.16); color: #5eead4; padding: 2px 7px; border-radius: 999px; }
    .nav-section { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; padding: 6px 10px 4px; }
    .nav-btn { width: 100%; text-align: left; background: transparent; border: none; color: #cbd5e1; padding: 8px 10px; border-radius: 8px; cursor: pointer; font-size: 13px; display: flex; justify-content: space-between; align-items: center; }
    .nav-btn:hover { background: rgba(255,255,255,0.06); color: #ffffff; }
    .nav-btn.active { background: rgba(20,184,166,0.2); color: #5eead4; font-weight: 600; }
    .list-col { background: var(--panel); border-right: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
    .list-head { padding: 14px 16px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 8px; }
    .search { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; font-size: 13px; }
    .list-items { overflow-y: auto; flex: 1; }
    .entry-row { padding: 12px 16px; border-bottom: 1px solid var(--border); cursor: pointer; }
    .entry-row:hover { background: #f8fafc; }
    .entry-row.active { background: var(--accent-soft); border-left: 3px solid var(--accent); padding-left: 13px; }
    .entry-title { font-weight: 600; margin-bottom: 4px; color: var(--ink); }
    .entry-meta { font-size: 12px; color: var(--muted); display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .badge { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; display: inline-block; }
    .b-draft { background: #e2e8f0; color: #334155; }
    .b-published { background: #dcfce7; color: var(--ok); }
    .b-scheduled { background: #fef3c7; color: var(--warn); }
    .b-fail { background: #fee2e2; color: var(--fail); }
    .b-pass { background: #dcfce7; color: var(--ok); }
    .b-warn { background: #fef3c7; color: var(--warn); }
    .b-stale { background: #f1f5f9; color: #475569; }
    .main { display: flex; flex-direction: column; overflow: hidden; }
    .topbar { background: var(--panel); border-bottom: 1px solid var(--border); padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
    .tabs { display: flex; gap: 4px; background: #f1f5f9; padding: 4px; border-radius: 10px; }
    .tab { border: none; background: transparent; padding: 6px 12px; border-radius: 7px; cursor: pointer; font-size: 13px; color: var(--muted); font-weight: 500; }
    .tab.active { background: #ffffff; color: var(--ink); box-shadow: 0 1px 2px rgba(15,23,42,0.08); }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn { border: 1px solid var(--border); background: #ffffff; color: var(--ink); padding: 7px 12px; border-radius: 8px; cursor: pointer; font-size: 12px; font-weight: 600; }
    .btn:hover { background: #f8fafc; }
    .btn-primary { background: var(--accent); border-color: var(--accent); color: #ffffff; }
    .btn-primary:hover { opacity: 0.92; }
    .btn-danger { border-color: #fecaca; color: var(--fail); }
    .stage { flex: 1; overflow-y: auto; padding: 20px; }
    .preview-bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 8px; flex-wrap: wrap; }
    .preview-frame-wrap { display: flex; justify-content: center; }
    iframe.preview-frame { width: 100%; height: calc(100vh - 180px); border: 1px solid var(--border); border-radius: 12px; background: #ffffff; }
    iframe.preview-frame.mobile { width: 390px; }
    .card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px; margin-bottom: 14px; }
    .diff-pre { background: #0f172a; color: #e2e8f0; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; line-height: 1.5; white-space: pre-wrap; }
    .diff-add { color: #86efac; }
    .diff-rem { color: #fca5a5; }
    .note-box { width: 100%; min-height: 68px; border: 1px solid var(--border); border-radius: 8px; padding: 10px; font-family: inherit; font-size: 13px; margin-bottom: 8px; }
    .media-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 14px; }
    .media-card { background: #fff; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    .media-card img { width: 100%; aspect-ratio: 16 / 10; object-fit: cover; display: block; background: #0f172a; }
    .media-info { padding: 10px; font-size: 12px; }
    .empty { color: var(--muted); padding: 48px 20px; text-align: center; }
    .toast { position: fixed; bottom: 16px; right: 16px; background: #0f172a; color: #fff; padding: 10px 14px; border-radius: 8px; font-size: 13px; display: none; z-index: 100; }
  </style>
</head>
<body>
  <div class="shell">
    <aside class="nav">
      <div class="brand">
        <strong>GalleyCMS</strong>
        <span>Review Only</span>
      </div>
      <div id="nav-lists"></div>
      <div style="margin-top:auto; font-size:11px; color:#94a3b8; padding:8px;">
        Signed in as <strong style="color:#fff">${actorName}</strong><br/>
        No editor · Agents author via MCP/API
      </div>
    </aside>

    <section class="list-col">
      <div class="list-head">
        <strong id="list-title">Entries</strong>
        <input class="search" id="search-input" placeholder="Filter by slug, title, or path..." />
      </div>
      <div class="list-items" id="entry-list"></div>
    </section>

    <main class="main">
      <div class="topbar" id="topbar" style="display:none">
        <div class="tabs">
          <button class="tab active" data-tab="preview">Visual Preview</button>
          <button class="tab" data-tab="seo">OG &amp; SERP</button>
          <button class="tab" data-tab="checks">CI Checks &amp; Notes</button>
          <button class="tab" data-tab="diff">Diff &amp; Versions</button>
        </div>
        <div class="actions" id="entry-actions"></div>
      </div>
      <div class="stage" id="stage">
        <div class="empty">Select an entry to inspect its visual preview, OG/SERP cards, CI checks, and version history.</div>
      </div>
    </main>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const BASE = ${JSON.stringify(basePath)};
    const state = { schema: null, section: "all", entries: [], selectedId: null, detail: null, tab: "preview", viewport: "desktop" };

    function toast(msg) {
      const el = document.getElementById("toast");
      el.textContent = msg;
      el.style.display = "block";
      setTimeout(() => { el.style.display = "none"; }, 2800);
    }

    async function api(path, opts = {}) {
      const res = await fetch(BASE + "/api" + path, {
        headers: { "content-type": "application/json", ...(opts.headers || {}) },
        ...opts,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error?.message || "Request failed (" + res.status + ")");
      return json;
    }

    function esc(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    function renderNav() {
      const nav = document.getElementById("nav-lists");
      const s = state.schema;
      if (!s) return;
      const btn = (id, label) => '<button class="nav-btn ' + (state.section === id ? 'active' : '') + '" data-sec="' + esc(id) + '">' + esc(label) + '</button>';
      let html = btn("all", "All Content");
      if (s.collections.length) {
        html += '<div class="nav-section">Collections</div>' + s.collections.map(c => btn("col:" + c.name, c.label)).join("");
      }
      if (s.pages.length) {
        html += '<div class="nav-section">Page Templates</div>' + s.pages.map(p => btn("col:" + p.name, p.label)).join("");
      }
      if (s.singles.length) {
        html += '<div class="nav-section">Singles / Globals</div>' + s.singles.map(g => btn("col:" + g.name, g.label)).join("");
      }
      html += '<div class="nav-section">Operations</div>' + btn("releases", "Releases") + btn("media", "Media Library") + btn("redirects", "Redirects");
      nav.innerHTML = html;
      nav.querySelectorAll(".nav-btn").forEach(el => {
        el.onclick = () => { state.section = el.dataset.sec; state.selectedId = null; renderNav(); loadSection(); };
      });
    }

    async function loadSection() {
      const listEl = document.getElementById("entry-list");
      const topbar = document.getElementById("topbar");
      const stage = document.getElementById("stage");

      if (state.section === "media") {
        document.getElementById("list-title").textContent = "Media Library";
        topbar.style.display = "none";
        const { items } = await api("/media?limit=100");
        listEl.innerHTML = '<div class="empty">' + items.length + ' optimized asset(s)</div>';
        stage.innerHTML = '<div class="media-grid">' + items.map(m => {
          const orig = m.metadata?.originalBytes || m.bytes;
          const pct = orig > 0 ? Math.round((m.savingsBytes / orig) * 100) : 0;
          return '<div class="media-card"><img src="' + BASE + '/media/' + encodeURIComponent(m.id) + '" alt="' + esc(m.alt) + '" /><div class="media-info"><strong>' + esc(m.filename) + '</strong><div style="color:var(--muted);margin-top:4px">' + (m.width||"?") + '×' + (m.height||"?") + ' · ' + Math.round(m.bytes/1024) + ' KB' + (pct > 0 ? ' (-' + pct + '%)' : '') + ' · ' + m.variants.length + ' variants</div><div style="margin-top:4px;font-family:monospace;font-size:11px">media://' + esc(m.id) + '</div></div></div>';
        }).join("") + '</div>';
        return;
      }

      if (state.section === "releases") {
        document.getElementById("list-title").textContent = "Releases";
        topbar.style.display = "none";
        const releases = await api("/releases");
        listEl.innerHTML = '<div class="empty">' + releases.length + ' release(s)</div>';
        stage.innerHTML = releases.length ? releases.map(r => '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><strong>' + esc(r.name) + '</strong><span class="badge b-' + (r.status==="published"?"published":"draft") + '">' + esc(r.status) + '</span></div><p style="color:var(--muted)">' + esc(r.description || "") + ' · ' + r.items.length + ' entries</p><div class="actions">' + (r.status==="open" ? '<button class="btn btn-primary" onclick="publishRel(\\'' + r.id + '\\')">Publish Release</button>' : '') + (r.status==="published" ? '<button class="btn btn-danger" onclick="rollbackRel(\\'' + r.id + '\\')">Rollback Release</button>' : '') + '</div></div>').join("") : '<div class="empty">No releases yet. Agents can group multi-page launches via galley_releases.</div>';
        return;
      }

      if (state.section === "redirects") {
        document.getElementById("list-title").textContent = "Redirects";
        topbar.style.display = "none";
        const redirects = await api("/redirects");
        listEl.innerHTML = '<div class="empty">' + redirects.length + ' redirect(s)</div>';
        stage.innerHTML = redirects.length ? '<div class="card">' + redirects.map(r => '<div style="padding:8px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between"><span><code>' + esc(r.fromPath) + '</code> → <code>' + esc(r.toPath) + '</code></span><span class="badge b-draft">' + r.statusCode + '</span></div>').join("") + '</div>' : '<div class="empty">No redirects configured. Slug/path changes on published pages create 301 redirects automatically.</div>';
        return;
      }

      const q = document.getElementById("search-input").value.trim();
      const params = new URLSearchParams({ limit: "100" });
      if (state.section.startsWith("col:")) params.set("collection", state.section.slice(4));
      if (q) params.set("query", q);
      const { items } = await api("/entries?" + params.toString());
      state.entries = items;
      document.getElementById("list-title").textContent = state.section === "all" ? "All Content (" + items.length + ")" : state.section.slice(4) + " (" + items.length + ")";
      listEl.innerHTML = items.length ? items.map(e => {
        const title = e.draftData?.title || e.draftData?.name || e.slug;
        const ahead = e.liveVersion && e.draftVersion > e.liveVersion;
        return '<div class="entry-row ' + (state.selectedId === e.id ? 'active' : '') + '" data-id="' + esc(e.id) + '"><div class="entry-title">' + esc(title) + '</div><div class="entry-meta"><span class="badge b-' + esc(e.status) + '">' + esc(e.status) + '</span><span>' + esc(e.collection) + '</span><span>v' + e.draftVersion + (ahead ? ' (draft ahead of v' + e.liveVersion + ')' : '') + '</span></div></div>';
      }).join("") : '<div class="empty">No entries found.</div>';

      listEl.querySelectorAll(".entry-row").forEach(el => {
        el.onclick = () => selectEntry(el.dataset.id);
      });
    }

    async function selectEntry(id) {
      state.selectedId = id;
      document.querySelectorAll(".entry-row").forEach(el => el.classList.toggle("active", el.dataset.id === id));
      state.detail = await api("/entries/" + encodeURIComponent(id));
      document.getElementById("topbar").style.display = "flex";
      renderActions();
      renderStage();
    }

    function renderActions() {
      const e = state.detail.entry;
      const act = document.getElementById("entry-actions");
      act.innerHTML =
        '<button class="btn" id="btn-checks">Run Checks</button>' +
        '<button class="btn" id="btn-og">Generate OG Card</button>' +
        '<button class="btn" id="btn-copy-preview">Copy Preview Link</button>' +
        (e.liveVersion ? '<button class="btn btn-danger" id="btn-unpub">Unpublish</button>' : '') +
        '<button class="btn btn-primary" id="btn-pub">Publish v' + e.draftVersion + '</button>';

      document.getElementById("btn-checks").onclick = async () => {
        try { await api("/entries/" + e.id + "/checks/run", { method: "POST" }); toast("Deterministic checks refreshed."); selectEntry(e.id); }
        catch (err) { toast(err.message); }
      };
      document.getElementById("btn-og").onclick = async () => {
        try { await api("/og-card", { method: "POST", body: JSON.stringify({ entryId: e.id, attachToEntry: true, expectedVersion: e.draftVersion }) }); toast("1200×630 OG card generated & attached."); selectEntry(e.id); }
        catch (err) { toast(err.message); }
      };
      document.getElementById("btn-copy-preview").onclick = async () => {
        try {
          const link = await api("/entries/" + e.id + "/preview-link", { method: "POST" });
          const full = new URL(link.path, window.location.origin).toString();
          await navigator.clipboard?.writeText(full).catch(() => {});
          toast("Signed preview link ready: " + link.path);
        } catch (err) { toast(err.message); }
      };
      document.getElementById("btn-pub").onclick = async () => {
        try { await api("/entries/" + e.id + "/publish", { method: "POST", body: JSON.stringify({ expectedVersion: e.draftVersion }) }); toast("Published!"); loadSection(); selectEntry(e.id); }
        catch (err) { toast(err.message); }
      };
      const unpub = document.getElementById("btn-unpub");
      if (unpub) unpub.onclick = async () => {
        try { await api("/entries/" + e.id + "/unpublish", { method: "POST" }); toast("Unpublished."); loadSection(); selectEntry(e.id); }
        catch (err) { toast(err.message); }
      };
    }

    async function renderStage() {
      const stage = document.getElementById("stage");
      const { entry, publishGate, reviewNotes } = state.detail;

      if (state.tab === "preview" || state.tab === "seo") {
        const mode = state.tab === "seo" ? "seo" : "page";
        const src = BASE + "/preview/" + encodeURIComponent(entry.id) + "?mode=" + mode + "&v=" + entry.draftVersion;
        stage.innerHTML =
          '<div class="preview-bar">' +
            '<div><strong>' + esc(entry.collection + "/" + entry.slug) + '</strong>' + (entry.path ? ' · <code>' + esc(entry.path) + '</code>' : '') + '</div>' +
            (mode === "page" ? '<div class="actions"><button class="btn" id="vp-desk">Desktop</button><button class="btn" id="vp-mob">Mobile (390px)</button><a class="btn" href="' + src + '" target="_blank">Open Tab ↗</a></div>' : '') +
          '</div>' +
          '<div class="preview-frame-wrap"><iframe class="preview-frame ' + (mode==="page" && state.viewport==="mobile" ? "mobile" : "") + '" src="' + src + '"></iframe></div>';
        const d = document.getElementById("vp-desk");
        const m = document.getElementById("vp-mob");
        if (d) d.onclick = () => { state.viewport = "desktop"; renderStage(); };
        if (m) m.onclick = () => { state.viewport = "mobile"; renderStage(); };
        return;
      }

      if (state.tab === "checks") {
        const checks = publishGate?.checks || [];
        const gateHtml = '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><strong>Publish Gate</strong><span class="badge ' + (publishGate?.allowed ? 'b-pass' : 'b-fail') + '">' + (publishGate?.allowed ? 'Ready to publish' : 'Blocked') + '</span></div>' + (publishGate?.reasons?.length ? '<ul style="color:var(--fail);margin:8px 0 0;padding-left:18px">' + publishGate.reasons.map(r => '<li>' + esc(r) + '</li>').join("") + '</ul>' : '<p style="color:var(--muted);margin:8px 0 0">All required checks passed on v' + entry.draftVersion + '.</p>') + '</div>';
        const checksHtml = checks.map(c => {
          const anns = c.run?.annotations || [];
          return '<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><div><strong>' + esc(c.checkName) + '</strong>' + (c.required ? ' <span class="badge b-draft">required</span>' : '') + '</div><span class="badge b-' + (c.status==="pass"?"pass":c.status==="warn"?"warn":c.status==="fail"?"fail":"stale") + '">' + esc(c.status) + '</span></div><div style="color:var(--muted);font-size:12px;margin-top:4px">' + esc(c.run?.summary || "Not run yet") + (c.run ? ' · ' + esc(c.run.source) + ' (' + esc(c.run.actorName) + ')' : '') + '</div>' + (anns.length ? '<ul style="margin:10px 0 0;padding-left:18px;font-size:12px">' + anns.map(a => '<li><strong>[' + esc(a.severity) + '] ' + esc(a.fieldPath || a.ruleId) + (a.line ? ':' + a.line : '') + '</strong>: ' + esc(a.message) + (a.suggestion ? ' <em>(' + esc(a.suggestion) + ')</em>' : '') + '</li>').join("") + '</ul>' : '') + '</div>';
        }).join("");
        const notesHtml = '<div class="card"><strong>Human Review Notes (Agent-Readable Feedback)</strong><p style="color:var(--muted);font-size:12px;margin:4px 0 10px">Leave revision feedback without editing text directly. Agents pull open notes via MCP.</p><textarea class="note-box" id="note-body" placeholder="Example: Tighten the opening paragraph and swap the hero screenshot."></textarea><button class="btn btn-primary" id="btn-add-note">Add Review Note</button><div style="margin-top:14px">' + (reviewNotes || []).map(n => '<div style="padding:8px 0;border-top:1px solid var(--border);display:flex;justify-content:space-between;gap:8px"><div><span class="badge ' + (n.status==="open"?"b-warn":"b-pass") + '">' + esc(n.status) + '</span> ' + esc(n.body) + '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + esc(n.authorName) + ' on v' + n.version + '</div></div></div>').join("") + '</div></div>';
        stage.innerHTML = gateHtml + checksHtml + notesHtml;
        document.getElementById("btn-add-note").onclick = async () => {
          const body = document.getElementById("note-body").value.trim();
          if (!body) return;
          try { await api("/entries/" + entry.id + "/reviews", { method: "POST", body: JSON.stringify({ body }) }); toast("Review note saved for agent."); selectEntry(entry.id); }
          catch (err) { toast(err.message); }
        };
        return;
      }

      if (state.tab === "diff") {
        const [diffRes, versions] = await Promise.all([
          api("/entries/" + encodeURIComponent(entry.id) + "/diff"),
          api("/entries/" + encodeURIComponent(entry.id) + "/versions"),
        ]);
        const diffHtml = '<div class="card"><strong>Diff: ' + esc(diffRes.fromLabel) + ' → ' + esc(diffRes.toLabel) + '</strong><p style="color:var(--muted);font-size:12px">' + esc(diffRes.diff.summary) + '</p>' +
          (diffRes.diff.fieldDiffs || []).map(f => '<div style="margin-top:10px"><code>' + esc(f.field) + '</code> (' + esc(f.kind) + ')' + (f.unifiedDiff ? '<pre class="diff-pre">' + f.unifiedDiff.split("\\n").map(l => '<span class="' + (l.startsWith("+")?"diff-add":l.startsWith("-")?"diff-rem":"") + '">' + esc(l) + '</span>').join("\\n") + '</pre>' : '<pre class="diff-pre">- ' + esc(JSON.stringify(f.before)) + '\\n+ ' + esc(JSON.stringify(f.after)) + '</pre>') + '</div>').join("") +
          (diffRes.diff.blockDiffs || []).map(b => '<div style="margin-top:10px"><span class="badge b-draft">' + esc(b.kind) + '</span> Block <code>' + esc(b.blockType) + '</code> (' + esc(b.blockId) + ')</div>').join("") +
          '</div>';
        const verHtml = '<div class="card"><strong>Version History</strong>' + versions.map(v => '<div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px"><div><strong>v' + v.version + '</strong> <span class="badge b-draft">' + esc(v.kind) + '</span> ' + esc(v.message || "") + '<div style="font-size:11px;color:var(--muted)">' + esc(v.actorName) + ' (' + esc(v.actorKind) + ') · ' + esc(v.createdAt) + '</div></div><div class="actions"><button class="btn" onclick="rollbackVer(\\'' + entry.id + '\\',' + v.version + ',\\'draft\\')">Restore Draft</button><button class="btn btn-danger" onclick="rollbackVer(\\'' + entry.id + '\\',' + v.version + ',\\'live\\')">Rollback Live</button></div></div>').join("") + '</div>';
        stage.innerHTML = diffHtml + verHtml;
      }
    }

    window.rollbackVer = async (id, targetVersion, target) => {
      try { await api("/entries/" + id + "/rollback", { method: "POST", body: JSON.stringify({ targetVersion, target }) }); toast("Rolled back " + target + " to v" + targetVersion); loadSection(); selectEntry(id); }
      catch (err) { toast(err.message); }
    };
    window.publishRel = async (id) => {
      try { await api("/releases/" + id + "/publish", { method: "POST" }); toast("Release published!"); loadSection(); }
      catch (err) { toast(err.message); }
    };
    window.rollbackRel = async (id) => {
      try { await api("/releases/" + id + "/rollback", { method: "POST" }); toast("Release rolled back!"); loadSection(); }
      catch (err) { toast(err.message); }
    };

    document.querySelectorAll(".tab").forEach(btn => {
      btn.onclick = () => {
        state.tab = btn.dataset.tab;
        document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === state.tab));
        renderStage();
      };
    });
    document.getElementById("search-input").addEventListener("input", () => loadSection());

    (async () => {
      state.schema = await api("/schema");
      renderNav();
      await loadSection();
    })().catch(err => toast(err.message));
  </script>
</body>
</html>`;
}
