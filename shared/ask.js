/* "Ask" box for the decks.
 *
 * Offline (always): matches the question against the deck's slides and FAQ and
 * answers from them. Works from disk or any static host (e.g. GitHub Pages).
 * Live (when served by ../ask_server.py): also streams an answer from a model,
 * grounded in the same slides, FAQ and measured data.
 *
 * A deck calls Ask.init({ deck, slides, faq, data, go, current }):
 *   slides  () => [{ id, title, text }]   plain text per slide (search + model context)
 *   faq     [{ q, keys, a, slides }]       curated answers (Markdown), keys = extra search words
 *   data    object (optional)              measured results, sent to the model as JSON
 *   go(id)  jump to a slide;  current() => { id, title }
 *   link(id) (optional) URL for an [[id]] that is not in this deck
 */
(function () {
  const STOP = new Set("a an and are as at be but by can do does for from how i if in into is it its me my of on or our so that the their them then there these this to was we what when where which who why will with would you your there's it's seem seems mean means meaning explain tell about please".split(" "));
  const stem = w => w.replace(/(ing|ed|es|s)$/, "").replace(/(.)\1$/, "$1");
  const words = s => (s || "").toLowerCase().replace(/[^a-z0-9.+#-]+/g, " ").split(" ").filter(w => w && !STOP.has(w)).map(stem);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const short = t => { t = t.replace(/:.*$/, ""); return t.length > 42 ? t.slice(0, 40) + "…" : t; };
  // Text labels of an SVG diagram, one per <text>, so the model and search can see what the picture says.
  const svgText = html => { const d = document.createElement("div"); d.innerHTML = html || "";
    return [...d.querySelectorAll("text")].map(t => t.textContent.trim()).filter(Boolean).join(" · "); };
  const plain = html => { const d = document.createElement("div"); d.innerHTML = html || ""; return d.textContent.replace(/\s+/g, " ").trim(); };

  let cfg, index = [], live = null, history = [], busy = false;

  // ------------------------------------------------------------ search
  function buildIndex() {
    const docs = [];
    cfg.slides().forEach(s => docs.push({ kind: "slide", id: s.id, title: s.title, text: s.text, t: words(s.title + " " + s.id), b: words(s.text) }));
    (cfg.faq || []).forEach((f, i) => docs.push({ kind: "faq", id: "faq" + i, title: f.q, f, t: words(f.q + " " + (f.keys || "")), b: words(f.a) }));
    const df = {};
    docs.forEach(d => new Set([...d.t, ...d.b]).forEach(w => df[w] = (df[w] || 0) + 1));
    docs.forEach(d => d.idf = w => Math.log(1 + docs.length / (df[w] || 1)));
    index = docs;
  }
  function search(q) {
    const here = cfg.current().id, qs = [...new Set(words(q))];
    return index.map(d => {
      let sc = 0, hit = 0;
      qs.forEach(w => { const i = d.idf(w), inT = d.t.includes(w), n = d.b.filter(x => x === w).length;
        if (inT) sc += 3 * i; if (n) sc += i * Math.min(3, 1 + Math.log(n)); if (inT || n) hit++; });
      const cov = qs.length ? hit / qs.length : 0;              // share of the question's words this doc contains
      sc = sc / Math.sqrt(1 + qs.length) * cov * cov;
      if (sc && d.kind === "slide" && d.id === here) sc *= 1.6;  // the slide on screen is the likely subject
      return { d, sc, cov };
    }).filter(r => r.sc > 0).sort((a, b) => b.sc - a.sc);
  }

  // ------------------------------------------------------------ markdown (small, escapes everything first)
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
      .replace(/(^|[\s(])_([^_\s][^_]*)_/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\[\[([\w-]+)\]\]/g, (m, id) => {
        const s = cfg.slides().find(x => x.id === id);
        if (s) return `<button class="ask-chip" data-askgo="${id}">${esc(short(s.title))}</button>`;
        const url = cfg.link && cfg.link(id);   // a slide in another deck
        return url ? `<a class="ask-chip" href="${esc(url)}" target="_blank" style="text-decoration:none">${esc(id)} ↗</a>` : esc(id);
      });
  }
  function md(src) {
    const out = [], lines = src.replace(/\r/g, "").split("\n");
    for (let i = 0; i < lines.length;) {
      const l = lines[i];
      if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:-]+\|/.test(lines[i + 1] || "")) {
        const row = r => r.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()));
        const head = row(l); i += 2; const body = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(row(lines[i++]));
        out.push(`<table><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`); continue;
      }
      if (/^#{1,6}\s/.test(l)) { out.push(`<h4>${inline(l.replace(/^#+\s*/, ""))}</h4>`); i++; continue; }
      if (/^\s*([-*]|\d+[.)])\s+/.test(l)) {
        const ol = /^\s*\d/.test(l), items = [];
        while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) {
          let it = lines[i++].replace(/^\s*([-*]|\d+[.)])\s+/, "");
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i])) it += " " + lines[i++].trim();
          items.push(`<li>${inline(it)}</li>`);
        }
        out.push(ol ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`); continue;
      }
      if (!l.trim()) { i++; continue; }
      const buf = [l]; i++;
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*]|\d+[.)])\s+|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<p>${inline(buf.join(" "))}</p>`);
    }
    return out.join("");
  }

  // ------------------------------------------------------------ UI
  let $panel, $out, $q, $send, $mode, $live, $eff;
  function ui() {
    const fab = document.createElement("button");
    fab.className = "ask-fab"; fab.textContent = "Ask a question ( / )"; fab.onclick = () => open();
    $panel = document.createElement("section");
    $panel.className = "ask";
    $panel.innerHTML = `<div class="ask-head"><b>Ask</b><span class="ask-mode">offline · slides + FAQ</span>
        <label class="sp" hidden><input type="checkbox" checked> live answer</label><label class="ask-eff" hidden title="How hard the model thinks: low = fast (presenting), higher = more thorough (learning)">effort <select></select></label><button class="ask-x" title="Clear" data-clear>⟲</button><button class="ask-x" title="Close (Esc)" data-close>×</button></div>
      <div class="ask-form"><textarea rows="1" placeholder="A term or a question, e.g. “what is the knee?”"></textarea><button>Ask</button></div>
      <div class="ask-out"></div>
      <div class="ask-tip">Enter to ask · Shift+Enter new line · Esc close</div>`;
    document.body.append(fab, $panel);
    $out = $panel.querySelector(".ask-out"); $q = $panel.querySelector("textarea"); $send = $panel.querySelector(".ask-form button");
    $mode = $panel.querySelector(".ask-mode"); $live = $panel.querySelector("label.sp"); $eff = $panel.querySelector(".ask-eff");
    $panel.querySelector("[data-close]").onclick = close;
    $panel.querySelector("[data-clear]").onclick = () => { history = []; $out.innerHTML = ""; $q.focus(); };
    $send.onclick = () => ask($q.value);
    $q.addEventListener("input", () => { $q.style.height = "auto"; $q.style.height = $q.scrollHeight + "px"; });
    $panel.addEventListener("keydown", e => {
      e.stopPropagation();                                   // keep deck shortcuts (← → M N) out of the text box
      if (e.key === "Escape") close();
      else if (e.key === "Enter" && !e.shiftKey && e.target === $q) { e.preventDefault(); ask($q.value); }
    });
    $panel.addEventListener("click", e => {
      const go = e.target.closest("[data-askgo]"); if (go) cfg.go(go.dataset.askgo);
      const fq = e.target.closest("[data-faq]"); if (fq) showFaq(cfg.faq[+fq.dataset.faq], true);
    });
    document.addEventListener("keydown", e => {
      if (e.key === "/" && !$panel.classList.contains("show") && !/INPUT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); open(); }
    });
  }
  function open() { $panel.classList.add("show"); $q.focus(); }
  function close() { $panel.classList.remove("show"); }

  function turn(qText) {
    const t = document.createElement("div"); t.className = "ask-turn";
    t.innerHTML = `<div class="ask-q">${esc(qText)}</div>`;
    $out.prepend(t); return t;
  }
  function related(hits, skipFaq) {
    const slides = hits.filter(h => h.d.kind === "slide").slice(0, 4);
    const faqs = hits.filter(h => h.d.kind === "faq" && h.d.f !== skipFaq).slice(0, 2);
    if (!slides.length && !faqs.length) return "";
    return `<div class="ask-rel">Related: ${slides.map(h => `<button class="ask-chip" data-askgo="${h.d.id}">${esc(short(h.d.title))}</button>`).join("")}
      ${faqs.map(h => `<button class="ask-faqq" data-faq="${cfg.faq.indexOf(h.d.f)}">${esc(h.d.f.q)}</button>`).join("")}</div>`;
  }
  function showFaq(f, standalone) {
    const t = standalone ? turn(f.q) : null;
    const html = `<div class="ask-a faq">${md(f.a)}${(f.slides || []).length ? `<p>${f.slides.map(id => inline(`[[${id}]]`)).join(" ")}</p>` : ""}</div><div class="ask-src">from the deck's FAQ</div>`;
    if (t) t.insertAdjacentHTML("beforeend", html);
    return html;
  }

  async function ask(text) {
    const q = text.trim(); if (!q || busy) return;
    $q.value = ""; $q.style.height = "auto";
    const hits = search(q), t = turn(q);
    const top = hits[0], useLive = live && $live.querySelector("input").checked;
    const termOnly = q.split(/\s+/).length <= 3;

    // A short term that names a slide: jump straight there.
    if (termOnly && top && top.d.kind === "slide" && top.sc > 2.5) {
      cfg.go(top.d.id);
      t.insertAdjacentHTML("beforeend", `<div class="ask-src">opened the slide ${inline(`[[${top.d.id}]]`)}</div>${related(hits.slice(1))}`);
      return;
    }
    if (!useLive) {
      const bestFaq = hits.find(h => h.d.kind === "faq"), bestSlide = hits.find(h => h.d.kind === "slide");
      const quote = bestSlide && excerpt(bestSlide.d, q);
      if (bestFaq && bestFaq.cov >= 0.5 && bestFaq.sc >= 0.8 * top.sc) t.insertAdjacentHTML("beforeend", showFaq(bestFaq.d.f) + related(hits, bestFaq.d.f));
      else if (quote) t.insertAdjacentHTML("beforeend", `<div class="ask-a faq"><p>No prepared answer for that one. What ${inline(`[[${bestSlide.d.id}]]`)} says:</p>${quote}</div>${related(hits.filter(h => h !== bestSlide))}`);
      else if (top) t.insertAdjacentHTML("beforeend", `<div class="ask-a faq"><p>No prepared answer for that one. The closest slides and questions:</p></div>${related(hits)}`);
      else t.insertAdjacentHTML("beforeend", `<div class="ask-a err"><p>Nothing in this deck matches. Try a single term, e.g. “batching” or “p95”.</p></div>`);
      if (!live) t.insertAdjacentHTML("beforeend", `<div class="ask-src">offline mode · clone the repo and run <code>make serve</code> for live answers</div>`);
      return;
    }
    await liveAnswer(q, hits, t);
  }

  // The sentences of a slide that share the most words with the question.
  function excerpt(d, q) {
    const qs = new Set(words(q));
    const sents = (d.text || "").split(/\n|(?<=[.!?])\s+(?=[A-Z“"(])/).map(x => x.trim()).filter(x => x.length > 12);
    const best = sents.map((x, i) => ({ x, i, n: words(x).filter(w => qs.has(w)).length })).filter(o => o.n > 0)
      .sort((a, b) => b.n - a.n || a.i - b.i).slice(0, 2).sort((a, b) => a.i - b.i);
    return best.length ? `<ul>${best.map(o => `<li>${inline(o.x)}</li>`).join("")}</ul>` : "";
  }

  async function liveAnswer(q, hits, t) {
    busy = true; $send.disabled = true;
    const $a = document.createElement("div"); $a.className = "ask-a"; $a.innerHTML = `<span class="ask-dots">thinking</span>`;
    const $src = document.createElement("div"); $src.className = "ask-src";
    t.append($a, $src); t.insertAdjacentHTML("beforeend", related(hits));
    let acc = "", raf = 0, meta = null, err = null;
    const paint = () => { raf = 0; $a.innerHTML = md(acc) || `<span class="ask-dots">thinking</span>`; };
    try {
      const focus = [...new Set([cfg.current().id, ...hits.slice(0, 8).map(h => h.d.id)])];
      const res = await fetch("/api/ask", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, history, current: { ...cfg.current(), text: (cfg.slides().find(s => s.id === cfg.current().id) || {}).text || "" }, focus, context: context(), effort: $eff.hidden ? undefined : $eff.querySelector("select").value }),
      });
      if (!res.ok) throw new Error(`helper answered ${res.status}`);
      const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl; while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.t) { acc += ev.t; if (!raf) raf = requestAnimationFrame(paint); }
          if (ev.error) err = ev.error;
          if (ev.done) meta = ev;
        }
      }
    } catch (e) { err = `Live answer unavailable (${e.message}).`; }
    cancelAnimationFrame(raf); paint();
    if (err) {
      $a.classList.add("err"); $a.innerHTML = (acc ? md(acc) : "") + `<p>${esc(err)}</p>`;
      const f = hits.find(h => h.d.kind === "faq"); if (f) t.insertAdjacentHTML("beforeend", showFaq(f.d.f));
    }
    if (meta) {
      const u = meta.usage, cache = u && u.cache_read ? ` · ${u.cache_read.toLocaleString()} tokens from cache` : "";
      $src.textContent = `live · ${meta.model}${meta.effort ? " · effort " + meta.effort : ""}${cache}`;
      history.push({ role: "user", content: q }, { role: "assistant", content: acc });
      history = history.slice(-6);
    }
    busy = false; $send.disabled = false; $q.focus();
  }

  // Same bytes for every question, so the model server can cache it.
  let ctxCache = null;
  function context() {
    if (ctxCache) return ctxCache;
    const docs = cfg.slides().map(s => ({ id: s.id, title: s.title, text: s.text }));
    (cfg.faq || []).forEach((f, i) => docs.push({ id: "faq" + i, title: "FAQ: " + f.q, text: f.a }));
    return (ctxCache = { deck: cfg.deck, docs, data: cfg.data ? JSON.stringify(cfg.data) : "" });
  }

  async function probe() {
    if (location.protocol === "file:") return;
    try {
      const r = await fetch("/api/ask/health", { cache: "no-store" });
      if (!r.ok) return;
      live = await r.json();
      $mode.textContent = `live · ${live.model}`; $mode.classList.add("live"); $live.hidden = false;
      if (live.effort) {                                     // Claude: effort per question, remembered in this browser
        const sel = $eff.querySelector("select"), saved = localStorage.getItem("askEffort");
        sel.innerHTML = live.efforts.map(e => `<option>${e}</option>`).join("");
        sel.value = live.efforts.includes(saved) ? saved : live.effort;
        sel.onchange = () => localStorage.setItem("askEffort", sel.value);
        $eff.hidden = false;
      }
    } catch (_) { /* static hosting: offline only */ }
  }

  window.Ask = {
    init(c) {
      cfg = c; buildIndex(); ui();
      // ?ask=… opens the box and asks (handy for links in lesson notes)
      const pre = new URLSearchParams(location.search).get("ask");
      probe().then(() => { if (pre) { open(); ask(pre); } });
    },
    plain, svgText,
  };
})();
