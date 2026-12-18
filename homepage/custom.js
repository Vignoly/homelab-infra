/* Powerhouse dashboard — small UX layer on top of custom.css
   1. ambient light blobs so the glass has colour to refract
   2. the POWERHOUSE wordmark inside the widget bar
   3. a live clock with seconds (the native datetime widget only ticks
      once a minute and cannot show seconds)
   Everything is idempotent: safe to run more than once. */
(function () {
  "use strict";

  var REDUCED = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- 1. ambient light ---------- */
  function ensureAurora() {
    if (document.querySelector(".ph-aurora")) return;
    var wrap = document.createElement("div");
    wrap.className = "ph-aurora";
    wrap.setAttribute("aria-hidden", "true");
    for (var i = 1; i <= 3; i++) {
      var b = document.createElement("div");
      b.className = "ph-blob ph-blob-" + i;
      wrap.appendChild(b);
    }
    if (REDUCED) wrap.querySelectorAll(".ph-blob").forEach(function (b) {
      b.style.animation = "none";
    });
    document.body.insertBefore(wrap, document.body.firstChild);
  }

  /* ---------- 2. wordmark + time-aware greeting line ---------- */
  function ensureBrand() {
    var box = document.querySelector("div:has(> #widgets-wrap)");
    if (!box) return;
    if (box.querySelector(".ph-topline")) return;
    var line = document.createElement("div");
    line.className = "ph-topline";
    var brand = document.createElement("span");
    brand.className = "ph-brand";
    brand.textContent = "General";
    var hello = document.createElement("span");
    hello.className = "ph-hello";
    var hdate = document.createElement("span");
    hdate.className = "ph-hello-date";
    line.appendChild(brand);
    line.appendChild(hello);
    line.appendChild(hdate);
    box.insertBefore(line, box.firstChild);
  }

  function greetingFor(d) {
    var h = d.getHours();
    if (h < 5) return "Good night";
    if (h < 12) return "Good morning";
    if (h < 18) return "Good afternoon";
    return "Good evening";
  }

  /* ---------- 3. live clock ---------- */
  var timeFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
  var secFmt = new Intl.DateTimeFormat("en-US", { second: "2-digit" });
  var dateFmt = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
  var clockEls = null;

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  /* assign only when the value actually changes — a blind textContent write
     replaces the text node, which the MutationObserver would see as a change
     and this would spin forever */
  function setText(node, value) {
    if (node && node.textContent !== value) node.textContent = value;
  }

  function buildClock(host) {
    var clock = document.createElement("div");
    clock.className = "ph-clock";
    var time = document.createElement("div");
    time.className = "ph-clock-time";
    var main = document.createElement("span");
    main.className = "ph-time-main";
    var secs = document.createElement("span");
    secs.className = "ph-secs";
    var ampm = document.createElement("span");
    ampm.className = "ph-ampm";
    time.appendChild(main);
    time.appendChild(secs);
    time.appendChild(ampm);
    var date = document.createElement("div");
    date.className = "ph-clock-date";
    clock.appendChild(time);
    clock.appendChild(date);
    host.appendChild(clock);
    host.classList.add("ph-clock-host");
    return { main: main, secs: secs, ampm: ampm, date: date };
  }

  function ensureClock() {
    if (clockEls && document.body.contains(clockEls.main)) return;
    var host = document.querySelector(".information-widget-datetime");
    if (!host) { clockEls = null; return; }
    var existing = host.querySelector(".ph-clock");
    if (existing) {
      clockEls = {
        main: existing.querySelector(".ph-time-main"),
        secs: existing.querySelector(".ph-secs"),
        ampm: existing.querySelector(".ph-ampm"),
        date: existing.querySelector(".ph-clock-date"),
      };
      host.classList.add("ph-clock-host");
      return;
    }
    clockEls = buildClock(host);
  }

  function tick() {
    ensureClock();
    if (!clockEls || !clockEls.main) return;
    var now = new Date();
    var parts = timeFmt.formatToParts(now);
    var hhmm = "";
    var dayPeriod = null;
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].type === "dayPeriod") dayPeriod = parts[i].value;
      else hhmm += parts[i].value;
    }
    if (dayPeriod) {
      setText(clockEls.main, hhmm);
      setText(clockEls.ampm, dayPeriod.toUpperCase());
      if (clockEls.ampm.style.display !== "") clockEls.ampm.style.display = "";
    } else {
      setText(clockEls.main, hhmm);
      setText(clockEls.ampm, "");
      if (clockEls.ampm.style.display !== "none") clockEls.ampm.style.display = "none";
    }
    var ss = now.getSeconds();
    setText(clockEls.secs, ":" + (ss < 10 ? "0" + ss : String(ss)));
    setText(clockEls.date, dateFmt.format(now));
    var hello = document.querySelector(".ph-topline .ph-hello");
    if (hello) setText(hello, greetingFor(now));
    var hdate = document.querySelector(".ph-topline .ph-hello-date");
    if (hdate) setText(hdate, dateFmt.format(now));
  }

  /* ---------- 4. tidy the machine stats ---------- */
  /* glances renders a threshold row ("90°C Warn") under the package temp that
     is noise on a dashboard — hide any stat row whose caption is a threshold */
  function tidyStats() {
    var rows = document.querySelectorAll('.information-widget-glances .information-widget-resource [class*="min-w-"] > div');
    for (var i = 0; i < rows.length; i++) {
      var label = rows[i].querySelector('div.pr-1');
      if (!label) continue;
      var t = label.textContent.trim().toLowerCase();
      var hide = t === 'warn' || t === 'critical';
      if (hide && rows[i].style.display !== 'none') rows[i].style.display = 'none';
      if (!hide && rows[i].style.display === 'none') rows[i].style.display = '';
    }
  }

  /* ---------- 5. flag containers with an image behind their tag ---------- */
  /* "update available" turns the service row's light amber (li.ph-upd, styled in
     custom.css which also prints the "update available" caption under the name) */
  function markOutdated() {
    var vals = document.querySelectorAll('.service-block-value');
    for (var i = 0; i < vals.length; i++) {
      var txt = vals[i].textContent;
      var out = /update available/i.test(txt);
      var unknown = !out && /update unknown/i.test(txt);
      var block = vals[i].closest('.service-block');
      if (block) {
        if (out && !block.classList.contains('ph-outdated')) block.classList.add('ph-outdated');
        if (!out && block.classList.contains('ph-outdated')) block.classList.remove('ph-outdated');
      }
      var card = vals[i].closest('li.service');
      if (!card) continue;
      var has = card.classList.contains('ph-upd');
      if (out && !has) card.classList.add('ph-upd');
      if (!out && has) card.classList.remove('ph-upd');
      var hasU = card.classList.contains('ph-unk');
      if (unknown && !hasU) card.classList.add('ph-unk');
      if (!unknown && hasU) card.classList.remove('ph-unk');
    }
  }


  /* ---------- 6. downloads — what qBittorrent is pulling right now -------
     The data comes from our own loopback JSON (127.0.0.1:8098/torrents.json),
     reached through homepage's server-side customapi proxy, so it works from
     the LAN and from the tailnet without CORS and without exposing anything.
     The widget's position in widgets.yaml is resolved by scanning once. */
  var DL_INDEX = null;
  var DL_LAST = "";
  var DL_SCANNING = false;
  var DL_TRY = 0;

  function dlHost() {
    var box = document.querySelector("div:has(> #widgets-wrap)");
    if (!box) return null;
    var host = document.getElementById("ph-dl");
    if (host) return host;
    host = document.createElement("section");
    host.id = "ph-dl";
    host.className = "ph-dl";
    var head = document.createElement("div");
    head.className = "ph-dl-head";
    var title = document.createElement("span");
    title.className = "ph-dl-title";
    title.textContent = "Downloads";
    var note = document.createElement("span");
    note.className = "ph-dl-note";
    note.textContent = "connecting\u2026";
    head.appendChild(title);
    head.appendChild(note);
    var rows = document.createElement("ul");
    rows.className = "ph-dl-rows";
    host.appendChild(head);
    host.appendChild(rows);
    /* keep the machine panel above the queue when both exist */
    var sys = document.getElementById("ph-sys");
    if (sys) sys.insertAdjacentElement("afterend", host);
    else box.insertAdjacentElement("afterend", host);
    return host;
  }

  function dlRow(t) {
    var li = document.createElement("li");
    li.className = "ph-dl-row";

    /* poster art: a 2:3 thumbnail on the left. Falls back to a monogram tile so
       the grid never collapses while a lookup is still resolving. */
    var art = document.createElement("div");
    art.className = "ph-dl-art";
    if (t.poster && /^https?:\/\//i.test(t.poster)) {
      var img = document.createElement("img");
      img.className = "ph-dl-poster";
      img.loading = "lazy";
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.src = t.poster;
      img.onerror = function () {
        art.classList.add("ph-dl-art-fallback");
        art.textContent = (t.name || "?").trim().charAt(0).toUpperCase();
        if (img.parentNode) img.parentNode.removeChild(img);
      };
      art.appendChild(img);
    } else {
      art.className += " ph-dl-art-fallback";
      art.textContent = (t.name || "?").trim().charAt(0).toUpperCase();
    }

    var body = document.createElement("div");
    body.className = "ph-dl-body";

    var line = document.createElement("div");
    line.className = "ph-dl-line";
    var name = document.createElement("span");
    name.className = "ph-dl-name";
    name.textContent = t.name; /* torrent names are untrusted input — never innerHTML */
    name.setAttribute("title", t.name);
    var app = null;
    if (t.app) {
      app = document.createElement("span");
      app.className = "ph-dl-app";
      app.textContent = t.app;
      app.setAttribute("title", "requested by " + t.app);
    }
    var pct = document.createElement("span");
    pct.className = "ph-dl-pct";
    pct.textContent = t.pct_text;
    line.appendChild(name);
    if (app) line.appendChild(app);
    line.appendChild(pct);

    var track = document.createElement("div");
    track.className = "ph-dl-track";
    var fill = document.createElement("i");
    fill.style.width = Math.max(0.8, Math.min(100, t.pct || 0)) + "%";
    if ((t.pct || 0) >= 99.9) fill.className = "done";
    track.appendChild(fill);

    var meta = document.createElement("div");
    meta.className = "ph-dl-meta";
    var stalled = t.state === "stalledDL" || t.speed === "0 B/s";
    var speed = document.createElement("span");
    speed.textContent = stalled ? "stalled" : t.speed;
    if (stalled) speed.className = "ph-dl-stall";
    meta.appendChild(speed);

    /* the ETA is what he actually looks for, so it gets its own chip */
    var eta = document.createElement("span");
    eta.className = "ph-dl-eta";
    /* 100% means the remaining seconds are meaningless — say what is happening instead */
    var almostDone = (t.pct || 0) >= 99.9 || t.eta === "0s" || t.state === "moving" || t.state === "checkingUP";
    eta.textContent = almostDone ? "finishing\u2026" : ("\u23f1 " + t.eta);
    eta.setAttribute("title", "time remaining");
    meta.appendChild(eta);

    var left = document.createElement("span");
    left.textContent = t.left + " left";
    meta.appendChild(left);

    body.appendChild(line);
    body.appendChild(track);
    body.appendChild(meta);
    li.appendChild(art);
    li.appendChild(body);
    return li;
  }

  function dlRender(data) {
    var host = dlHost();
    if (!host) return;
    var rows = host.querySelector(".ph-dl-rows");
    var note = host.querySelector(".ph-dl-note");
    if (!rows || !note) return;
    var sum = (data && data.summary) || {};
    var down = sum.downloading || 0;
    /* Ember: an idle queue collapses its column so the freed width goes to Services */
    document.documentElement.classList.toggle("ph-dl-idle", down <= 0);
    document.documentElement.classList.toggle("ph-dl-busy", down >= 4);
    if (data && data.ok === false) {
      setText(note, "qBittorrent unreachable");
    } else if (!down) {
      setText(note, "idle");
    } else {
      setText(note, down + " downloading \u00b7 " + sum.speed_text + " \u00b7 " + sum.left_text + " left" +
        (sum.queued ? " \u00b7 " + sum.queued + " queued" : ""));
    }
    rows.textContent = "";
    var list = (data && data.torrents) || [];
    if (!list.length) {
      var empty = document.createElement("li");
      empty.className = "ph-dl-empty";
      empty.textContent = data && data.ok === false
        ? "Queue unreachable \u2014 qBittorrent or its VPN sidecar is down."
        : "Nothing downloading right now.";
      rows.appendChild(empty);
      return;
    }
    for (var i = 0; i < list.length; i++) rows.appendChild(dlRow(list[i]));
    if (data.more > 0) {
      var li = document.createElement("li");
      li.className = "ph-dl-empty";
      li.textContent = "+" + data.more + " more downloading";
      rows.appendChild(li);
    }
  }

  function dlFetch() {
    if (DL_INDEX === null) { dlScan(0); return; }
    fetch("/api/widgets/customapi?index=" + DL_INDEX, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.torrents) { DL_INDEX = null; return; }
        var key = JSON.stringify(j);
        if (key === DL_LAST) return;
        DL_LAST = key;
        dlRender(j);
        DL_DATA = j;
      })
      .catch(function () { /* leave the last render on screen */ });
  }

  function dlScan(i) {
    if (DL_SCANNING || i > 8) return;
    DL_TRY = Date.now();
    DL_SCANNING = true;
    (function next(k) {
      if (k > 8) { DL_SCANNING = false; return; }
      fetch("/api/widgets/customapi?index=" + k, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (j && j.torrents) {
            DL_INDEX = k;
            DL_LAST = "";
            DL_SCANNING = false;
            dlFetch();
          } else {
            next(k + 1);
          }
        })
        .catch(function () { next(k + 1); });
    })(i);
  }

  /* the bar pill duplicates the section on a small screen — tag it so the
     phone media query can drop it */
  function markDlPill() {
    var pills = document.querySelectorAll(".information-widget-customapi");
    for (var i = 0; i < pills.length; i++) {
      var label = pills[i].querySelector(".information-widget-label");
      var isDl = label && /torrents/i.test(label.textContent);
      if (isDl && !pills[i].classList.contains("ph-dl-pill")) pills[i].classList.add("ph-dl-pill");
    }
  }

  /* ---------- 7. the whole Powerhouse, and the NAS ----------------------
     glances only knows the Proxmox host. This panel adds what it cannot
     see: the guest inventory, and the NAS pool read over NFS. Data comes
     from our own loopback JSON (127.0.0.1:8097/system.json) through
     homepage's server-side proxy, same trick as the downloads panel. */
  var SYS_INDEX = null;
  var SYS_LAST = "";
  var SYS_SCANNING = false;
  var SYS_TRY = 0;

  function sysHost() {
    var box = document.querySelector("div:has(> #widgets-wrap)");
    if (!box) return null;
    var host = document.getElementById("ph-sys");
    if (host) return host;
    host = document.createElement("section");
    host.id = "ph-sys";
    host.className = "ph-sys";
    var head = document.createElement("div");
    head.className = "ph-sys-head";
    var title = document.createElement("span");
    title.className = "ph-sys-title";
    title.textContent = "Powerhouse";
    var note = document.createElement("span");
    note.className = "ph-sys-note";
    note.textContent = "connecting\u2026";
    head.appendChild(title);
    head.appendChild(note);
    var grid = document.createElement("div");
    grid.className = "ph-sys-grid";
    host.appendChild(head);
    host.appendChild(grid);
    box.insertAdjacentElement("afterend", host);
    return host;
  }

  function tile(label, value, sub, tone) {
    var el = document.createElement("div");
    el.className = "ph-sys-tile" + (tone ? " ph-sys-" + tone : "");
    var l = document.createElement("div");
    l.className = "ph-sys-label";
    l.textContent = label;
    var v = document.createElement("div");
    v.className = "ph-sys-value";
    v.textContent = value;
    el.appendChild(l);
    el.appendChild(v);
    if (sub) {
      var s = document.createElement("div");
      s.className = "ph-sys-sub";
      s.textContent = sub;
      el.appendChild(s);
    }
    return el;
  }

  function bar(pct) {
    var t = document.createElement("div");
    t.className = "ph-sys-bar";
    var f = document.createElement("i");
    f.style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
    if ((pct || 0) >= 90) f.className = "hot";
    else if ((pct || 0) >= 75) f.className = "warm";
    t.appendChild(f);
    return t;
  }

  function sysRender(d) {
    var host = sysHost();
    if (!host) return;
    var grid = host.querySelector(".ph-sys-grid");
    var note = host.querySelector(".ph-sys-note");
    if (!grid || !note) return;
    grid.textContent = "";

    if (!d || d.ok === false) {
      setText(note, "stats unreachable");
      return;
    }
    var p = d.pve || {};

    grid.appendChild(tile("CPU", p.cpu_text || "?", (p.cores || "?") + " cores"));
    grid.appendChild(tile("RAM", p.mem_line || "-", (p.mem_pct != null ? p.mem_pct + "% used" : "")));
    grid.appendChild(tile("Temp", (p.temp != null ? p.temp + "\u00b0C" : "-"), "package", (p.temp >= 80 ? "warn" : "")));
    grid.appendChild(tile("Uptime", p.uptime || "-", ""));

    // Headline is physical storage (LVM PVs + any zpool), not the pve-root LV:
    // df("/") reports 45 GB of a 119 GB NVMe because pve-data lives in LVM-thin.
    var rootTile = tile("Storage", p.disk_line || "-",
      (p.disk_pct != null ? p.disk_pct + "% used" : ""), (p.disk_pct >= 85 ? "warn" : ""));
    rootTile.appendChild(bar(p.disk_pct));
    if (p.disk_parts) {
      rootTile.setAttribute("title", p.disk_parts +
        (p.disk_root_pct != null ? " \u00b7 system LV " + p.disk_root_pct + "% used" : ""));
    }
    grid.appendChild(rootTile);

    var dk = d.docker;
    if (dk) {
      var dt = tile("Docker", (dk.running != null ? dk.running + " running" : "-"),
        dk.updates ? dk.updates + " updates" : "all up to date", (dk.updates ? "warn" : ""));
      if (dk.updates_text) dt.setAttribute("title", dk.updates_text);
      grid.appendChild(dt);
    }

    /* VMs + LXC — last cell of the same strip */
    var guestsEl = document.createElement("div");
    guestsEl.className = "ph-sys-guests";
    var gv = document.createElement("div");
    gv.className = "ph-sys-guest-value";
    gv.textContent = (p.guests_running != null && p.guests_total != null)
      ? p.guests_running + "/" + p.guests_total + " up" : "\u2014";
    var gs = document.createElement("div");
    gs.className = "ph-sys-guest-sub";
    gs.textContent = (p.guests_line || "")
      .replace(/^\s*\d+\/\d+\s*up\s*\u00b7?\s*/, "")
      .replace(/\s*in guests\s*$/i, " RAM");
    guestsEl.appendChild(gv);
    guestsEl.appendChild(gs);
    var tip = [];
    if (dk) tip.push("docker " + dk.running + (dk.updates ? " \u00b7 " + dk.updates + " updates" : ""));
    var list = d.guests || [];
    for (var i = 0; i < list.length; i++) {
      var g = list[i];
      var gb = g.mem / 1073741824;
      tip.push(g.name + " " + (g.running ? (gb < 0.1 ? "<0.1 GB" : (Math.round(gb * 10) / 10) + " GB") : "down"));
    }
    if (tip.length) guestsEl.setAttribute("title", tip.join(" \u00b7 "));
    grid.appendChild(guestsEl);

    /* header note, in parts so the phone can drop the RAM figure and keep the freshness */
    note.textContent = "";
    var na = document.createElement("span");
    na.textContent = (p.guests_running != null && p.guests_total != null)
      ? p.guests_running + "/" + p.guests_total + " up" : (p.guests_line || "");
    var nm = document.createElement("span");
    nm.className = "ph-sys-note-mem";
    var memTxt = (p.guests_line || "").replace(/^\s*\d+\/\d+\s*up\s*\u00b7?\s*/, "");
    nm.textContent = memTxt ? " \u00b7 " + memTxt : "";
    var nt = document.createElement("span");
    nt.textContent = " \u00b7 updated " + String(d.updated || "").slice(0, 5);
    note.appendChild(na);
    note.appendChild(nm);
    note.appendChild(nt);

    /* the NAS is a second machine — it gets its own strip, not a tile here */
    try { nasRender(d); } catch (e) {}
  }

  /* ---------- 7b. the NAS strip: TrueNAS at a glance --------------------
     Same panel anatomy as #ph-sys (label / value / sub, hairline rules),
     fed by the `nas` block of the same system.json. Pools and alerts are
     live TrueNAS API reads; a non-ONLINE pool turns its own cell. */
  function nasHost() {
    var box = document.querySelector("div:has(> #widgets-wrap)");
    if (!box) return null;
    var sys = document.getElementById("ph-sys");
    var host = document.getElementById("ph-nas");
    if (host) {
      /* keep the order Powerhouse -> NAS -> Briefing -> Downloads stable
         (dlHost/digHost insert themselves straight after #ph-sys) */
      if (sys && sys.nextElementSibling !== host) sys.insertAdjacentElement("afterend", host);
      return host;
    }
    host = document.createElement("section");
    host.id = "ph-nas";
    host.className = "ph-sys ph-nas";
    var head = document.createElement("div");
    head.className = "ph-sys-head";
    var title = document.createElement("span");
    title.className = "ph-sys-title";
    title.textContent = "NAS";
    var note = document.createElement("span");
    note.className = "ph-sys-note";
    note.textContent = "connecting\u2026";
    head.appendChild(title);
    head.appendChild(note);
    var grid = document.createElement("div");
    grid.className = "ph-sys-grid";
    host.appendChild(head);
    host.appendChild(grid);
    if (sys) sys.insertAdjacentElement("afterend", host);
    else box.insertAdjacentElement("afterend", host);
    return host;
  }

  function plural(n, word) {
    return n + " " + (n === 1 ? word : word + "s");
  }

  function nasRender(d) {
    var host = nasHost();
    if (!host) return;
    var grid = host.querySelector(".ph-sys-grid");
    var note = host.querySelector(".ph-sys-note");
    if (!grid || !note) return;
    grid.textContent = "";
    note.textContent = "";
    var n = (d && d.nas) || {};

    if (!n.online || n.api === false) {
      setText(note, n.online ? "API key missing" : "unreachable");
      grid.appendChild(tile("NAS", n.online ? "no API" : "offline",
        n.online ? "/root/truenas-api.key" : "TrueNAS not answering", "warn"));
      return;
    }

    /* CPU */
    var cpu = tile("CPU", n.cpu != null ? Math.round(n.cpu) + "%" : "-",
      (n.cores ? n.cores + " cores" : "") + (n.load != null ? (n.cores ? " \u00b7 " : "") + "load " + Number(n.load).toFixed(2) : ""),
      (n.cpu != null && n.cpu >= 90 ? "warn" : ""));
    if (n.model) cpu.setAttribute("title", n.model + " \u00b7 " + (n.cores || "?") + " cores \u00b7 load " + n.load);
    grid.appendChild(cpu);

    /* RAM — ZFS ARC eats most of it, so the honest number is what is available */
    var ram = tile("RAM", (n.mem_available_text || "-") + " free",
      "of " + (n.mem_total_text || "?") + " \u00b7 ZFS ARC");
    ram.setAttribute("title", "Available memory \u00b7 ZFS ARC uses the rest as cache");
    grid.appendChild(ram);

    /* Temp — package temp, plus the disk spread when the API reports it */
    var temps = n.disk_temps || {};
    var tnames = Object.keys(temps);
    var tvals = tnames.map(function (k) { return temps[k]; });
    var tmin = tvals.length ? Math.min.apply(null, tvals) : null;
    var tmax = tvals.length ? Math.max.apply(null, tvals) : null;
    var tsub = "cpu" + (tvals.length ? " \u00b7 disks " + Math.round(tmin) + "\u2013" + Math.round(tmax) + "\u00b0C" : "");
    var tTile = tile("Temp", n.temp != null ? Math.round(n.temp) + "\u00b0C" : "-", tsub,
      (n.temp != null && n.temp >= 75) ? "warn" : "");
    if (tnames.length) {
      tTile.setAttribute("title", tnames.sort().map(function (k) { return k + " " + temps[k] + "\u00b0C"; }).join(" \u00b7 "));
    }
    grid.appendChild(tTile);

    /* Uptime + version */
    grid.appendChild(tile("Uptime", n.uptime || "-", "TrueNAS " + (n.version || "?")));

    /* Pools: tank, backup, cold — a non-ONLINE pool shows its own state */
    var pools = n.pools || [];
    for (var i = 0; i < pools.length; i++) {
      var p = pools[i];
      var up = p.status === "ONLINE";
      var label = p.name === "cold" ? "Cold Drive" : p.name;
      var pt;
      if (up) {
        pt = tile(label, p.alloc_text + " / " + p.size_text, p.pct + "% used", (p.pct >= 85 ? "warn" : ""));
        pt.appendChild(bar(p.pct));
        pt.setAttribute("title", "pool " + p.name + " \u00b7 ONLINE \u00b7 " + p.free_text + " free");
      } else {
        var tone = p.status === "DEGRADED" ? "warn" : "bad";
        pt = tile(label, p.status, p.status === "DEGRADED" ? "degraded" : "not replicating", tone);
        pt.setAttribute("title", "pool " + p.name + " \u00b7 " + p.status +
          (p.healthy ? "" : " \u00b7 health not OK") + " \u00b7 " + p.free_text + " free \u00b7 snapshots on it are not updating");
      }
      grid.appendChild(pt);
    }

    /* Alerts */
    var al = n.alerts || { critical: 0, warning: 0, info: 0, items: [] };
    var at, toneA = "";
    if (al.critical) toneA = "bad";
    else if (al.warning) toneA = "warn";
    var aval = al.critical ? plural(al.critical, "critical")
      : (al.warning ? plural(al.warning, "warning") : "all clear");
    var asub = al.critical
      ? (al.warning ? plural(al.warning, "warning") : (al.info ? plural(al.info, "info") : ""))
      : (al.warning ? (al.info ? plural(al.info, "info") : "no critical") : (al.info ? plural(al.info, "info") : ""));
    at = tile("Alerts", aval, asub, toneA);
    if (al.items && al.items.length) {
      at.setAttribute("title", al.items.map(function (x) { return x.level + ": " + x.text; }).join("\n"));
    }
    grid.appendChild(at);

    /* header note: the file services + freshness */
    var sv = n.services || [];
    var down = sv.filter(function (s) { return s.state !== "RUNNING"; });
    var svcTxt = "";
    if (sv.length) {
      svcTxt = down.length
        ? down.map(function (s) { return s.label + " down"; }).join(" \u00b7 ")
        : sv.map(function (s) { return s.label; }).join("/") + " up";
    }
    note.textContent = svcTxt ? svcTxt + " \u00b7 updated " + String(d.updated || "").slice(0, 5)
                              : "updated " + String(d.updated || "").slice(0, 5);
  }

  function sysFetch() {
    if (SYS_INDEX === null) { sysScan(0); return; }
    fetch("/api/widgets/customapi?index=" + SYS_INDEX, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.nas) { SYS_INDEX = null; return; }
        var key = JSON.stringify([j.updated, j.pve, j.nas, (j.guests || []).length, j.docker && [j.docker.running, j.docker.updates]]);
        if (key === SYS_LAST) return;
        SYS_LAST = key;
        sysRender(j);
        SYS_DATA = j;
      })
      .catch(function () { /* keep the last render */ });
  }

  function sysScan(i) {
    if (SYS_SCANNING || i > 8) return;
    SYS_TRY = Date.now();
    SYS_SCANNING = true;
    (function next(k) {
      if (k > 8) { SYS_SCANNING = false; return; }
      fetch("/api/widgets/customapi?index=" + k, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (j && j.nas) {
            SYS_INDEX = k;
            SYS_LAST = "";
            SYS_SCANNING = false;
            sysFetch();
          } else { next(k + 1); }
        })
        .catch(function () { next(k + 1); });
    })(i);
  }

  function markSysPill() {
    var pills = document.querySelectorAll(".information-widget-customapi");
    for (var i = 0; i < pills.length; i++) {
      var label = pills[i].querySelector(".information-widget-label");
      var isSys = label && /powerhouse/i.test(label.textContent);
      if (isSys && !pills[i].classList.contains("ph-sys-pill")) pills[i].classList.add("ph-sys-pill");
    }
  }


  /* ---------- 8. the briefing: Amazon / Steam / jobs -------------------
     Data comes from our own loopback JSON (127.0.0.1:8100/digest.json on pve)
     through homepage's server-side proxy, same trick as the other panels. */
  var DIG_INDEX = null;
  var DIG_LAST = "";
  var DIG_SCANNING = false;
  var DIG_TRY = 0;

  function digHost() {
    var box = document.querySelector("div:has(> #widgets-wrap)");
    if (!box) return null;
    var host = document.getElementById("ph-dig");
    if (host) return host;
    host = document.createElement("section");
    host.id = "ph-dig";
    host.className = "ph-dig";
    var head = document.createElement("div");
    head.className = "ph-dig-head";
    var title = document.createElement("span");
    title.className = "ph-dig-title";
    title.textContent = "Briefing";
    var note = document.createElement("span");
    note.className = "ph-dig-note";
    head.appendChild(title);
    head.appendChild(note);
    host.appendChild(head);
    var cols = document.createElement("div");
    cols.className = "ph-dig-cols";
    host.appendChild(cols);
    var sys = document.getElementById("ph-sys");
    if (sys) sys.insertAdjacentElement("afterend", host);
    else box.insertAdjacentElement("afterend", host);
    return host;
  }

  function digCol(label, items, render) {
    var col = document.createElement("div");
    col.className = "ph-dig-col";
    var h = document.createElement("div");
    h.className = "ph-dig-label";
    h.textContent = label;
    col.appendChild(h);
    if (!items || !items.length) {
      var e = document.createElement("div");
      e.className = "ph-dig-empty";
      e.textContent = "nothing today";
      col.appendChild(e);
      return col;
    }
    for (var i = 0; i < items.length; i++) {
      var a = document.createElement("a");
      a.className = "ph-dig-item";
      a.href = items[i].url || "#";
      a.target = "_blank";
      a.rel = "noreferrer";
      render(a, items[i]);
      col.appendChild(a);
    }
    return col;
  }

  function digLine(a, text, cls) {
    var d = document.createElement("div");
    d.className = "ph-dig-line" + (cls ? " " + cls : "");
    d.textContent = text;
    a.appendChild(d);
  }

  /* thumbnails: Amazon product photo (square) / Steam header (wide).
     If the image 404s or is blocked the item keeps its old text-only look. */
  function digThumb(a, url, wide) {
    if (!url || !/^https?:\/\//i.test(url)) return;
    var im = document.createElement("img");
    im.className = "ph-dig-thumb" + (wide ? " ph-dig-thumb-wide" : "");
    im.src = url;
    im.alt = "";
    im.loading = "lazy";
    im.referrerPolicy = "no-referrer";
    im.addEventListener("error", function () { if (this.parentNode) this.parentNode.removeChild(this); });
    a.appendChild(im);
  }

  function digBody() {
    var b = document.createElement("span");
    b.className = "ph-dig-body";
    return b;
  }

  function digRender(d) {
    var host = digHost();
    if (!host) return;
    var cols = host.querySelector(".ph-dig-cols");
    var note = host.querySelector(".ph-dig-note");
    if (!cols) return;
    cols.textContent = "";
    var am = ((d.amazon && d.amazon.items) || []).slice(0, 6);
    var st = ((d.steam && d.steam.items) || []).slice(0, 6);
    var jb = ((d.jobs && d.jobs.items) || []).slice(0, 6);

    /* Jobs first (desktop + mobile carousel), then Amazon, then Steam — six each */
    cols.appendChild(digCol("Jobs \u00b7 " + jb.length, jb, function (a, it) {
      var b = digBody();
      digLine(b, it.title, "ph-dig-t");
      var bits = [it.company, it.location, it.salary].filter(function (x) { return x; });
      digLine(b, bits.join(" \u00b7 "), "ph-dig-m");
      a.appendChild(b);
    }));

    cols.appendChild(digCol("Amazon \u00b7 " + am.length, am, function (a, it) {
      digThumb(a, it.image, false);
      var b = digBody();
      /* short label from the deal filter; full title stays in the tooltip */
      digLine(b, it.short || it.title, "ph-dig-t");
      if (it.short && it.title) a.setAttribute("title", it.title);
      var bits = [];
      if (it.you_pay != null) bits.push("$" + Number(it.you_pay).toFixed(2));
      else if (it.price != null) bits.push("$" + Number(it.price).toFixed(2));
      if (it.pct) bits.push(Math.round(it.pct) + "% off");
      if (it.coupon) bits.push("coupon " + it.coupon);
      digLine(b, bits.join(" \u00b7 "), "ph-dig-m");
      a.appendChild(b);
    }));

    cols.appendChild(digCol("Steam \u00b7 " + st.length, st, function (a, it) {
      digThumb(a, it.image, true);
      var b = digBody();
      digLine(b, it.name, "ph-dig-t");
      digLine(b, Math.round(it.pct) + "% off \u00b7 $" + Number(it.final).toFixed(2) +
        " (was $" + Number(it.original).toFixed(2) + ")", "ph-dig-m");
      a.appendChild(b);
    }));

    DIG_WHEN = d.updated || "";
    digAge();
  }

  /* "updated 14:46 · 3 h ago" — freshness of the briefing, refreshed by the clock */
  var DIG_WHEN = "";
  function digAge() {
    var note = document.querySelector("#ph-dig .ph-dig-note");
    if (!note || !DIG_WHEN) return;
    var t0 = Date.parse(DIG_WHEN);
    var when = String(DIG_WHEN).slice(11, 16);
    if (isNaN(t0)) { setText(note, "updated " + when); return; }
    var m = Math.floor((Date.now() - t0) / 60000);
    var age = m >= 60 ? Math.floor(m / 60) + " h ago" : (m >= 10 ? m + " min ago" : "");
    setText(note, "updated " + when + (age ? " \u00b7 " + age : ""));
  }

  function digFetch() {
    if (DIG_INDEX === null) { digScan(0); return; }
    fetch("/api/widgets/customapi?index=" + DIG_INDEX, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || (!j.amazon && !j.jobs)) { DIG_INDEX = null; return; }
        var key = JSON.stringify(j);
        if (key === DIG_LAST) return;
        DIG_LAST = key;
        digRender(j);
      })
      .catch(function () {});
  }

  function digScan(i) {
    if (DIG_SCANNING || i > 12) return;
    DIG_TRY = Date.now();
    DIG_SCANNING = true;
    (function next(k) {
      if (k > 12) { DIG_SCANNING = false; return; }
      fetch("/api/widgets/customapi?index=" + k, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          if (j && (j.amazon || j.jobs)) {
            DIG_INDEX = k;
            DIG_LAST = "";
            DIG_SCANNING = false;
            digFetch();
          } else { next(k + 1); }
        })
        .catch(function () { next(k + 1); });
    })(i);
  }

  function markDigPill() {
    var pills = document.querySelectorAll(".information-widget-customapi");
    for (var i = 0; i < pills.length; i++) {
      var label = pills[i].querySelector(".information-widget-label");
      var isDig = label && /briefing/i.test(label.textContent);
      if (isDig && !pills[i].classList.contains("ph-dig-pill")) pills[i].classList.add("ph-dig-pill");
    }
  }

  /* ---------- 9. top bar: status chips + "jump to" palette (Ctrl/⌘K) ---
     Patterns borrowed from the dashboards he asked me to study (Homarr,
     gethomepage, Dashy, Home Assistant): a header search with a visible
     keyboard shortcut, at-a-glance status chips, and one command palette.
     All of it is additive: if anything fails the stock page still works. */
  var MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  var SYS_DATA = null;
  var DL_DATA = null;
  var CHIPS_SIG = "";

  /* ---- the palette ---- */
  var PAL = null;
  var PAL_OPEN = false;
  var PAL_ROWS = [];
  var PAL_ACTIVE = 0;
  var PAL_RETURN = null;

  function serviceEntries() {
    var out = [];
    var cards = document.querySelectorAll("li.service");
    for (var i = 0; i < cards.length; i++) {
      var li = cards[i];
      var link = li.querySelector("a[href]");
      var href = link ? link.getAttribute("href") : "";
      if (!href) continue;
      var nameEl = li.querySelector(".service-name");
      var name = "";
      if (nameEl) {
        for (var c = 0; c < nameEl.childNodes.length; c++) {
          var n = nameEl.childNodes[c];
          if (n.nodeType === 3 && n.textContent.trim()) { name = n.textContent.trim(); break; }
        }
      }
      if (!name) name = li.getAttribute("data-name") || "";
      var descEl = li.querySelector(".service-description");
      var img = li.querySelector(".service-icon img");
      var grpEl = li.closest ? li.closest(".services-group") : null;
      var grpName = grpEl ? grpEl.querySelector(".service-group-name") : null;
      out.push({
        name: name,
        href: href,
        desc: descEl ? descEl.textContent.trim() : "",
        icon: img ? img.getAttribute("src") : "",
        group: grpName ? grpName.textContent.trim() : "",
      });
    }
    out.push({ name: "Gatus", href: "http://10.0.0.50:3010", desc: "Uptime checks & alert history", icon: "", group: "Status" });
    return out;
  }

  function scoreEntry(e, q) {
    if (!q) return 1;
    var name = e.name.toLowerCase();
    var hay = (e.name + " " + e.desc + " " + e.group).toLowerCase();
    var i = name.indexOf(q);
    if (i === 0) return 120;
    if (i > 0) return 90;
    if (hay.indexOf(q) >= 0) return 60;
    var j = 0;
    for (var k = 0; k < hay.length && j < q.length; k++) {
      if (hay.charAt(k) === q.charAt(j)) j++;
    }
    return j === q.length ? 25 : 0;
  }

  function paletteBuild() {
    var root = document.createElement("div");
    root.className = "ph-pal";
    root.id = "ph-pal";
    root.setAttribute("hidden", "");
    var back = document.createElement("div");
    back.className = "ph-pal-backdrop";
    root.appendChild(back);
    var panel = document.createElement("div");
    panel.className = "ph-pal-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Jump to a service");
    var row = document.createElement("div");
    row.className = "ph-pal-inputrow";
    var input = document.createElement("input");
    input.className = "ph-pal-input";
    input.type = "text";
    input.placeholder = "Jump to a service\u2026";
    input.setAttribute("aria-label", "Jump to a service");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("spellcheck", "false");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "ph-pal-list");
    row.appendChild(input);
    var esc = document.createElement("kbd");
    esc.className = "ph-kbd";
    esc.textContent = "esc";
    row.appendChild(esc);
    panel.appendChild(row);
    var list = document.createElement("div");
    list.className = "ph-pal-list";
    list.id = "ph-pal-list";
    list.setAttribute("role", "listbox");
    panel.appendChild(list);
    var foot = document.createElement("div");
    foot.className = "ph-pal-foot";
    var hint = document.createElement("span");
    hint.textContent = "\u2191\u2193 move \u00b7 \u21b5 open \u00b7 " + (MAC ? "\u2318" : "Ctrl+") + "\u21b5 new tab \u00b7 esc close";
    foot.appendChild(hint);
    panel.appendChild(foot);
    root.appendChild(panel);
    document.body.appendChild(root);

    back.addEventListener("click", palClose);
    input.addEventListener("input", function () { PAL_ACTIVE = 0; palRender(); });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { e.preventDefault(); palMove(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); palMove(-1); }
      else if (e.key === "Enter") { e.preventDefault(); palGo(PAL_ROWS[PAL_ACTIVE], e.metaKey || e.ctrlKey); }
      else if (e.key === "Escape") { e.preventDefault(); palClose(); }
      else if (e.key === "Tab") { e.preventDefault(); }
    });
    PAL = { root: root, input: input, list: list };
    return PAL;
  }

  function palRender() {
    if (!PAL) return;
    var q = PAL.input.value.trim();
    var ql = q.toLowerCase();
    var entries = serviceEntries();
    var scored = [];
    for (var i = 0; i < entries.length; i++) {
      var sc = scoreEntry(entries[i], ql);
      if (sc > 0) scored.push({ e: entries[i], s: sc, i: i });
    }
    scored.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    var rows = scored.map(function (x) { return x.e; });
    if (q) {
      rows.push({
        name: "Search the web for \u201c" + q + "\u201d",
        href: "http://" + location.hostname + ":8094/s?q=" + encodeURIComponent(q),
        desc: "SearXNG with DuckDuckGo fallback",
        icon: "",
        group: "Web",
        web: true,
      });
    }
    PAL_ROWS = rows;
    if (PAL_ACTIVE >= rows.length) PAL_ACTIVE = 0;

    var list = PAL.list;
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!rows.length) {
      var empty = document.createElement("div");
      empty.className = "ph-pal-empty";
      empty.textContent = "Nothing matches \u201c" + q + "\u201d.";
      list.appendChild(empty);
      return;
    }
    for (var r = 0; r < rows.length; r++) {
      var e = rows[r];
      var row = document.createElement("div");
      row.className = "ph-pal-row";
      row.id = "ph-pal-opt-" + r;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", "false");
      var ico = document.createElement("span");
      ico.className = "ph-pal-ico";
      if (e.icon) {
        var im = document.createElement("img");
        im.src = e.icon;
        im.alt = "";
        im.loading = "lazy";
        im.addEventListener("error", function () { this.style.display = "none"; });
        ico.appendChild(im);
      } else {
        ico.textContent = e.web ? "\u2315" : (e.name.charAt(0) || "\u2022");
      }
      row.appendChild(ico);
      var txt = document.createElement("span");
      txt.className = "ph-pal-txt";
      var nm = document.createElement("span");
      nm.className = "ph-pal-name";
      nm.textContent = e.name;
      txt.appendChild(nm);
      if (e.desc) {
        var ds = document.createElement("span");
        ds.className = "ph-pal-desc";
        ds.textContent = e.desc;
        txt.appendChild(ds);
      }
      row.appendChild(txt);
      if (e.group) {
        var gp = document.createElement("span");
        gp.className = "ph-pal-group";
        gp.textContent = e.group;
        row.appendChild(gp);
      }
      (function (idx) {
        row.addEventListener("mousemove", function () {
          if (PAL_ACTIVE !== idx) { PAL_ACTIVE = idx; palSelect(); }
        });
        row.addEventListener("click", function (ev) {
          palGo(PAL_ROWS[idx], ev.metaKey || ev.ctrlKey);
        });
      })(r);
      list.appendChild(row);
    }
    palSelect();
  }

  function palSelect() {
    if (!PAL) return;
    var rows = PAL.list.children;
    for (var i = 0; i < rows.length; i++) {
      var on = i === PAL_ACTIVE;
      rows[i].setAttribute("aria-selected", on ? "true" : "false");
      if (on && rows[i].scrollIntoView) rows[i].scrollIntoView({ block: "nearest" });
    }
    if (rows[PAL_ACTIVE]) PAL.input.setAttribute("aria-activedescendant", rows[PAL_ACTIVE].id);
  }

  function palMove(d) {
    if (!PAL_ROWS.length) return;
    PAL_ACTIVE = (PAL_ACTIVE + d + PAL_ROWS.length) % PAL_ROWS.length;
    palSelect();
  }

  function palGo(entry, newTab) {
    if (!entry || !entry.href) return;
    palClose();
    if (newTab) window.open(entry.href, "_blank", "noopener");
    else window.location.href = entry.href;
  }

  function palOpen() {
    if (PAL_OPEN) return;
    var p = PAL || paletteBuild();
    PAL_OPEN = true;
    PAL_RETURN = document.activeElement;
    PAL_ACTIVE = 0;
    p.input.value = "";
    p.root.removeAttribute("hidden");
    palRender();
    setTimeout(function () { try { p.input.focus(); } catch (e) {} }, 0);
  }

  function palClose() {
    if (!PAL_OPEN || !PAL) return;
    PAL_OPEN = false;
    PAL.root.setAttribute("hidden", "");
    if (PAL_RETURN && PAL_RETURN.focus) { try { PAL_RETURN.focus(); } catch (e) {} }
  }

  function ensureCmd() {
    var right = document.getElementById("information-widgets-right");
    if (!right) return;
    if (right.querySelector(".ph-cmd")) return;
    var form = right.querySelector(".information-widget-search");
    if (!form) return;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ph-cmd";
    btn.setAttribute("aria-label", "Jump to a service (Ctrl+K)");
    var lab = document.createElement("span");
    lab.className = "ph-cmd-label";
    lab.textContent = "Jump to\u2026";
    var kbd = document.createElement("kbd");
    kbd.className = "ph-kbd";
    kbd.textContent = MAC ? "\u2318K" : "Ctrl K";
    btn.appendChild(lab);
    btn.appendChild(kbd);
    btn.addEventListener("click", function () { palOpen(); });
    right.insertBefore(btn, form);
  }

  document.addEventListener("keydown", function (e) {
    var t = e.target || {};
    var tag = (t.tagName || "").toLowerCase();
    var editing = tag === "input" || tag === "textarea" || tag === "select" || t.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key || "").toLowerCase() === "k") {
      e.preventDefault();
      if (PAL_OPEN) palClose(); else palOpen();
      return;
    }
    if (e.key === "/" && !PAL_OPEN && !editing) {
      var si = document.querySelector(".information-widget-search input");
      if (si) { e.preventDefault(); si.focus(); }
    }
  });


  /* odd-count groups: let the last row item span all columns so no cell is empty */
  function markSpans() {
    document.querySelectorAll("#services .services-group").forEach(function (g) {
      var lis = g.querySelectorAll("li.service");
      for (var i = 0; i < lis.length; i++) lis[i].classList.remove("ph-span");
      if (lis.length % 2 === 1) lis[lis.length - 1].classList.add("ph-span");
    });
    document.querySelectorAll("#ph-dig .ph-dig-col").forEach(function (col) {
      var items = col.querySelectorAll(".ph-dig-item");
      for (var i = 0; i < items.length; i++) items[i].classList.remove("ph-span");
      if (items.length % 2 === 1) items[items.length - 1].classList.add("ph-span");
    });
  }

  /* ---------- 10. Ember: service state dots + chips footer ---------- */
  /* the status dot on each service row: grey when its HTTP monitor is not 2xx */
  function markServiceState() {
    var cards = document.querySelectorAll("#services li.service");
    for (var i = 0; i < cards.length; i++) {
      var mon = cards[i].querySelector(".site-monitor-status");
      var offline = false;
      if (mon) {
        var t = (mon.getAttribute("title") || "") + " " + mon.textContent;
        offline = !/status 2\d\d/i.test(t);
      }
      var has = cards[i].classList.contains("ph-off");
      if (offline && !has) cards[i].classList.add("ph-off");
      if (!offline && has) cards[i].classList.remove("ph-off");
      /* the caption text is hidden in short panels — keep it as a tooltip */
      if (!cards[i].getAttribute("title")) {
        cards[i].setAttribute("title", offline ? "not responding"
          : (cards[i].classList.contains("ph-upd") ? "update available"
            : (cards[i].classList.contains("ph-unk") ? "update unknown" : "responding")));
      }
    }
  }

  /* the services board's own score line — how many are responding / stale / unknown.
     Additive only: the lights and captions on each card are untouched. */
  var SVC_SIG = "";
  function svcScore() {
    var host = document.getElementById("services");
    if (!host) return;
    var cards = host.querySelectorAll("li.service");
    var total = cards.length;
    if (!total) return;
    var down = 0, upd = 0, unk = 0;
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].classList.contains("ph-off")) down++;
      if (cards[i].classList.contains("ph-upd")) upd++;
      if (cards[i].classList.contains("ph-unk")) unk++;
    }
    var sig = [total, down, upd, unk].join("|");
    var existing = host.querySelector(".ph-svc-head");
    if (sig === SVC_SIG && existing) return;
    var hdr = existing;
    if (!hdr) {
      hdr = document.createElement("div");
      hdr.className = "ph-svc-head";
      var g = host.querySelector(".services-group");
      if (g && g.parentNode === host) host.insertBefore(hdr, g);
      else host.appendChild(hdr);
    }
    hdr.textContent = "";
    var t = document.createElement("span");
    t.className = "ph-svc-title";
    t.textContent = "Services";
    var n = document.createElement("span");
    n.className = "ph-svc-note";
    var a = document.createElement("span");
    if (down) { a.className = "bad"; a.textContent = down + " not responding"; }
    else { a.className = "ok"; a.textContent = "all " + total + " responding"; }
    n.appendChild(a);
    if (upd) {
      n.appendChild(document.createTextNode(" \u00b7 "));
      var b = document.createElement("span");
      b.className = "warn";
      b.textContent = upd + " update available";
      n.appendChild(b);
    }
    if (unk) {
      n.appendChild(document.createTextNode(" \u00b7 "));
      var u = document.createElement("span");
      u.className = "ok";
      u.textContent = unk + " unknown";
      n.appendChild(u);
    }
    hdr.appendChild(t);
    hdr.appendChild(n);
    SVC_SIG = sig;
  }

  /* ---------- bootstrap: the app hydrates after custom.js loads -------- */
  function frame() {
    try {
      ensureBrand();
      ensureCmd();
      markSpans();
      markServiceState();
      tidyStats();
      markOutdated();
      svcScore();
      digAge();
      markDlPill();
      markSysPill();
      markDigPill();
      if (sysHost() && SYS_INDEX === null && !SYS_SCANNING && Date.now() - SYS_TRY > 30000) sysScan(0);
      nasHost();
      if (dlHost() && DL_INDEX === null && !DL_SCANNING && Date.now() - DL_TRY > 30000) dlScan(0);
      if (digHost() && DIG_INDEX === null && !DIG_SCANNING && Date.now() - DIG_TRY > 30000) digScan(0);
      tick();
    } catch (e) {
      /* never let a cosmetic script break the dashboard */
    }
  }

  frame();
  setInterval(frame, 1000);
  setInterval(function () { try { sysFetch(); } catch (e) {} }, 30000);
  setInterval(function () { try { dlFetch(); } catch (e) {} }, 15000);
  setInterval(function () { try { digFetch(); } catch (e) {} }, 300000);

  /* React can swap the widget subtree on its own; re-apply on mutations */
  if (window.MutationObserver) {
    var pending = false;
    var obs = new MutationObserver(function () {
      if (pending) return;
      pending = true;
      setTimeout(function () { pending = false; frame(); }, 300);
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }
})();
