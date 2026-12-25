/* Résidanat 2027 — app installée (téléphone et PC).
   Ce fichier ne touche pas au programme. Il donne seulement à l’app le service « en ligne »
   qu’elle utilise déjà dans Claude (window.claude.use("db") et use("user")), ici avec ton
   Firebase, et il relaie le chrono et deux rappels vers les notifications du téléphone
   (et, sur PC, vers les notifications de Windows par la coque de l’app). */
(function () {
  "use strict";
  var CFG = { apiKey: "AIzaSyBVXAdXlPa_axYJOqrhhwCcj1I941TdgQI", projectId: "residanat-a3fba" };
  var O = window.RES_TEST || {};                       /* adresses de test uniquement */
  var IDT = O.idt || "https://identitytoolkit.googleapis.com/v1/accounts:";
  var STS = O.sts || "https://securetoken.googleapis.com/v1/token";
  var FSB = O.fs || "https://firestore.googleapis.com/v1/";
  var LSA = "res27auth", LSK = "res27skip";
  var N = window.ResNative || null;                    /* pont natif de l’APK (absent sur PC) */
  var CONFIGURED = !/^__/.test(CFG.apiKey) && !/^__/.test(CFG.projectId);   /* synchronisation pas encore branchée : l'app reste sur l'appareil */

  /* ---------- compte (Firebase Auth, e-mail + mot de passe) ---------- */
  var A = null;
  try { A = JSON.parse(localStorage.getItem(LSA) || "null"); if (!A || !A.uid || !A.rt) A = null; } catch (e) { A = null; }
  function saveA() { try { if (A) localStorage.setItem(LSA, JSON.stringify(A)); else localStorage.removeItem(LSA); } catch (e) {} }

  function post(url, body, form) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" },
      body: form ? body : JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var m = (j.error && (j.error.message || j.error.status)) || ("HTTP " + r.status); var e = new Error(m); e.code = String(m); e.http = r.status; throw e; }
        return j;
      });
    });
  }
  function signIn(email, pw, create) {
    return post(IDT + (create ? "signUp" : "signInWithPassword") + "?key=" + CFG.apiKey,
      { email: email, password: pw, returnSecureToken: true }).then(function (j) {
      A = { uid: j.localId, email: j.email || email, rt: j.refreshToken, it: j.idToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
      saveA(); return A;
    });
  }
  var refreshing = null;
  var DEAD = /TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|INVALID_GRANT_TYPE|MISSING_REFRESH_TOKEN/;
  function token() {
    if (!A) return Promise.reject(new Error("NOT_SIGNED_IN"));
    if (A.it && Date.now() < A.exp - 120000) return Promise.resolve(A.it);
    if (!refreshing) refreshing = post(STS + "?key=" + CFG.apiKey,
      "grant_type=refresh_token&refresh_token=" + encodeURIComponent(A.rt), true).then(function (j) {
      A.it = j.id_token; A.rt = j.refresh_token || A.rt; A.exp = Date.now() + (+j.expires_in || 3600) * 1000;
      saveA(); refreshing = null; return A.it;
    }, function (e) {
      refreshing = null;
      if (DEAD.test(e.code || "")) { A = null; saveA(); }   /* compte fermé : il faudra se reconnecter */
      throw e;
    });
    return refreshing;
  }

  /* ---------- Firestore (REST) : users/{uid}/res/{main | m_AAAA-MM} ---------- */
  var UT = {};               /* heure de dernière écriture vue pour chaque document */
  var retryN = 0, retryT = 0;
  function base(uid) { return FSB + "projects/" + CFG.projectId + "/databases/(default)/documents/users/" + encodeURIComponent(uid) + "/res"; }
  function fsReq(method, url, body) {
    return token().then(function (t) {
      return fetch(url, {
        method: method,
        headers: { "Authorization": "Bearer " + t, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
      });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error((j.error && (j.error.status || j.error.message)) || ("HTTP " + r.status)); e.http = r.status; throw e; }
        return j;
      });
    });
  }
  function collection(uid) {
    return {
      get: function () {
        var docs = [], seen = {};
        function page(pt) {
          return fsReq("GET", base(uid) + "?pageSize=300" + (pt ? "&pageToken=" + encodeURIComponent(pt) : "")).then(function (j) {
            (j.documents || []).forEach(function (d) {
              var id = decodeURIComponent(d.name.split("/").pop()), f = d.fields && d.fields.j, v = null;
              try { v = f && f.stringValue != null ? JSON.parse(f.stringValue) : null; } catch (e) { v = null; }
              UT[id] = d.updateTime; seen[id] = 1;
              docs.push({ id: id, data: function () { return v; } });
            });
            return j.nextPageToken ? page(j.nextPageToken) : null;
          });
        }
        return page("").then(function () {
          Object.keys(UT).forEach(function (k) { if (!seen[k]) delete UT[k]; });
          return { docs: docs };
        });
      },
      doc: function (id) {
        return {
          /* écriture « seulement si personne n’a écrit depuis ma lecture » : sinon l’app relit et fusionne */
          set: function (data) {
            var pre = UT[id] ? "currentDocument.updateTime=" + encodeURIComponent(UT[id]) : "currentDocument.exists=false";
            return fsReq("PATCH", base(uid) + "/" + encodeURIComponent(id) + "?" + pre,
              { fields: { j: { stringValue: JSON.stringify(data) } } }).then(function (j) {
              UT[id] = j.updateTime; retryN = 0; return true;
            }, function (e) {
              if ((e.http === 400 || e.http === 409 || e.http === 412) && retryN < 6) {
                clearTimeout(retryT);
                retryT = setTimeout(function () { try { if (typeof flush == "function") flush(); } catch (x) {} }, Math.min(60000, 1500 * Math.pow(2, retryN++)));
              }
              throw e;
            });
          }
        };
      }
    };
  }
  var dbCap = {
    collection: function (path) {
      var m = /^data\/users\/([^/]+)\/res$/.exec(path || "");
      if (!m) throw new Error("Chemin non prévu : " + path);
      return collection(m[1]);
    }
  };

  /* ---------- identité : attend la connexion (ou « Plus tard ») ---------- */
  var waiters = [];
  var userCap = {
    id: function () {
      if (A && A.uid) return Promise.resolve(A.uid);
      var later = false; try { later = sessionStorage.getItem(LSK) === "1"; } catch (e) {}
      if (later) return Promise.resolve(null);
      return new Promise(function (res) { waiters.push(res); openLogin(); });
    }
  };
  function settle(v) { var w = waiters; waiters = []; w.forEach(function (f) { f(v); }); }

  if (CONFIGURED) window.claude = { use: function (n) { return Promise.resolve(n === "db" ? dbCap : n === "user" ? userCap : null); } };

  /* ---------- écran de connexion ---------- */
  var CSS = "#rsl{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;padding-top:max(20px,env(safe-area-inset-top));background:radial-gradient(120% 80% at 50% 0%,#16414a 0%,#0b2e33 55%,#071d21 100%);color:#eaf4f2;font-family:'Figtree','Plus Jakarta Sans',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;overflow:auto}" +
    "#rsl .k{width:100%;max-width:380px;text-align:center}" +
    "#rsl svg{width:84px;height:84px;margin:0 auto 14px;display:block}" +
    "#rsl h1{margin:0;font:600 30px/1.1 'Cormorant Garamond',Georgia,serif;letter-spacing:.01em}" +
    "#rsl .s{margin:8px 0 22px;color:#9fc4c0;font-size:14.5px;line-height:1.45}" +
    "#rsl form{display:grid;gap:10px;text-align:left}" +
    "#rsl label{font-size:12.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#9fc4c0}" +
    "#rsl .f{position:relative}#rsl input{width:100%;box-sizing:border-box;margin-top:5px;padding:13px 14px;border-radius:12px;border:1px solid rgba(216,180,90,.35);background:rgba(255,255,255,.06);color:#fff;font-size:16px;outline:none}" +
    "#rsl input:focus{border-color:#d8b45a;box-shadow:0 0 0 3px rgba(216,180,90,.18)}" +
    "#rsl .eye{position:absolute;right:8px;bottom:8px;border:0;background:none;color:#9fc4c0;font-size:13px;padding:6px}" +
    "#rsl .e{min-height:18px;color:#ffb4ab;font-size:13.5px;line-height:1.35}#rsl .e.ok{color:#5ee0d0}" +
    "#rsl button.go,#rsl button.nw{width:100%;padding:14px;border-radius:12px;font-size:16px;font-weight:700;cursor:pointer}" +
    "#rsl button.go{border:0;background:linear-gradient(135deg,#e2bc5c,#c9a04a);color:#0b2e33}" +
    "#rsl button.nw{border:1px solid rgba(216,180,90,.55);background:transparent;color:#f3e3b8}" +
    "#rsl button:disabled{opacity:.55}" +
    "#rsl .l{display:flex;justify-content:space-between;margin-top:14px}#rsl .l button{border:0;background:none;color:#9fc4c0;font-size:14px;padding:6px 2px;text-decoration:underline;text-underline-offset:3px}" +
    "#rsl .n{margin-top:18px;color:#7fa9a5;font-size:12.5px;line-height:1.4}" +
    "#rsa{margin-top:4px}#rsa button{margin-left:6px}";
  var LOGO = '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="rsg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0d48a"/><stop offset="1" stop-color="#c9a04a"/></linearGradient></defs>' +
    '<circle cx="50" cy="50" r="44" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="6"/>' +
    '<circle cx="50" cy="50" r="44" fill="none" stroke="url(#rsg)" stroke-width="6" stroke-linecap="round" stroke-dasharray="207 277" transform="rotate(-90 50 50)"/>' +
    '<text x="50" y="63" text-anchor="middle" font-family="Cormorant Garamond,Georgia,serif" font-size="42" font-weight="600" fill="#ffffff">R</text>' +
    '<text x="71" y="38" text-anchor="middle" font-family="Figtree,system-ui,sans-serif" font-size="13" font-weight="800" fill="#d8b45a">27</text></svg>';
  var FR = function (c) {
    c = String(c || "");
    if (/INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND/.test(c)) return "E-mail ou mot de passe incorrect.";
    if (/EMAIL_EXISTS/.test(c)) return "Ce compte existe déjà : touche « Se connecter ».";
    if (/WEAK_PASSWORD/.test(c)) return "Mot de passe trop court : 6 caractères minimum.";
    if (/INVALID_EMAIL|MISSING_EMAIL/.test(c)) return "Adresse e-mail invalide.";
    if (/MISSING_PASSWORD/.test(c)) return "Écris ton mot de passe.";
    if (/TOO_MANY_ATTEMPTS/.test(c)) return "Trop d’essais : réessaie dans quelques minutes.";
    if (/ADMIN_ONLY_OPERATION/.test(c)) return "Les nouvelles inscriptions sont fermées : touche « Se connecter ».";
    if (/USER_DISABLED/.test(c)) return "Ce compte est désactivé.";
    if (/OPERATION_NOT_ALLOWED|CONFIGURATION_NOT_FOUND/.test(c)) return "La connexion par e-mail n’est pas encore activée dans Firebase.";
    if (/API key|API_KEY/i.test(c)) return "Configuration Firebase invalide.";
    if (/Failed to fetch|NetworkError|Load failed|network/i.test(c)) return "Pas de connexion internet : réessaie.";
    return "Connexion impossible (" + c + ").";
  };
  var box = null;
  function openLogin() {
    if (box) return;
    function build() {
      var st = document.createElement("style"); st.textContent = CSS; document.head.appendChild(st);
      box = document.createElement("div"); box.id = "rsl"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.setAttribute("aria-label", "Connexion");
      box.innerHTML = '<div class="k">' + LOGO + '<h1>Résidanat 2027</h1>' +
        '<p class="s">Connecte-toi pour retrouver ta progression sur ton téléphone et sur ton PC.</p>' +
        '<form novalidate><label>E-mail<input name="em" type="email" inputmode="email" autocomplete="username" autocapitalize="off" spellcheck="false"></label>' +
        '<label class="f">Mot de passe<input name="pw" type="password" autocomplete="current-password"><button type="button" class="eye" aria-label="Afficher le mot de passe">Voir</button></label>' +
        '<div class="e" role="alert"></div>' +
        '<button type="submit" class="go">Se connecter</button><button type="button" class="nw">Créer mon compte</button></form>' +
        '<div class="l"><button type="button" class="fg">Mot de passe oublié ?</button><button type="button" class="sk">Plus tard</button></div>' +
        '<p class="n">Le même e-mail et le même mot de passe sur ton téléphone et sur ton PC.</p></div>';
      document.body.appendChild(box);
      var f = box.querySelector("form"), em = f.em, pw = f.pw, er = box.querySelector(".e"), bs = box.querySelectorAll("button");
      function busy(b) { for (var i = 0; i < bs.length; i++) bs[i].disabled = b; }
      function msg(t, ok) { er.textContent = t; er.className = ok ? "e ok" : "e"; }
      function go(create) {
        var e = em.value.trim(), p = pw.value;
        if (!/^\S+@\S+\.\S+$/.test(e)) { msg("Adresse e-mail invalide."); em.focus(); return; }
        if (p.length < 6) { msg("Mot de passe : 6 caractères minimum."); pw.focus(); return; }
        busy(true); msg(create ? "Création du compte…" : "Connexion…", true);
        signIn(e, p, create).then(function (a) {
          try { sessionStorage.removeItem(LSK); } catch (x) {}
          closeLogin(); settle(a.uid); acct(); askNotify();
        }, function (x) { busy(false); msg(FR(x.code || x.message)); });
      }
      f.addEventListener("submit", function (ev) { ev.preventDefault(); go(false); });
      box.querySelector(".nw").onclick = function () { go(true); };
      box.querySelector(".eye").onclick = function () { var v = pw.type === "password"; pw.type = v ? "text" : "password"; this.textContent = v ? "Cacher" : "Voir"; };
      box.querySelector(".fg").onclick = function () {
        var e = em.value.trim(); if (!/^\S+@\S+\.\S+$/.test(e)) { msg("Écris d’abord ton e-mail ci-dessus."); em.focus(); return; }
        busy(true);
        post(IDT + "sendOobCode?key=" + CFG.apiKey, { requestType: "PASSWORD_RESET", email: e }).then(function () {
          busy(false); msg("E-mail envoyé : ouvre le lien pour choisir un nouveau mot de passe.", true);
        }, function (x) { busy(false); msg(FR(x.code || x.message)); });
      };
      box.querySelector(".sk").onclick = function () { try { sessionStorage.setItem(LSK, "1"); } catch (x) {} closeLogin(); settle(null); askNotify(); };
      setTimeout(function () { try { em.focus(); } catch (x) {} }, 60);
    }
    if (document.body) build(); else document.addEventListener("DOMContentLoaded", build);
  }
  function closeLogin() { if (box) { box.remove(); box = null; } }

  /* ligne « compte » dans Réglages, juste sous l’état de la sauvegarde en ligne */
  function acct() {
    if (!CONFIGURED) return;
    var sy = document.getElementById("sy"); if (!sy) return;
    var p = document.getElementById("rsa");
    if (!p) { p = document.createElement("p"); p.id = "rsa"; p.className = "mu"; sy.parentNode.insertBefore(p, sy.nextSibling); }
    p.textContent = "";
    if (A) {
      p.appendChild(document.createTextNode("Compte : " + A.email));
      var b = document.createElement("button"); b.className = "mini"; b.textContent = "Se déconnecter";
      b.onclick = function () {
        if (!b.dataset.arm) { b.dataset.arm = "1"; b.textContent = "Confirmer la déconnexion"; setTimeout(function () { if (b.dataset.arm) { delete b.dataset.arm; b.textContent = "Se déconnecter"; } }, 5000); return; }
        try { if (typeof flushNow == "function") flushNow(); } catch (x) {}
        setTimeout(function () { A = null; saveA(); location.reload(); }, 1200);
      };
      p.appendChild(b);
    } else {
      var c = document.createElement("button"); c.className = "mini"; c.textContent = "☁️ Se connecter pour synchroniser";
      c.onclick = function () { try { sessionStorage.removeItem(LSK); } catch (x) {} location.reload(); };
      p.appendChild(c);
    }
    try { if (N && N.version) { var vv = document.createElement("span"); vv.style.cssText = "display:block;font-size:12px;opacity:.7;margin-top:2px"; vv.textContent = "Version : " + N.version() + (N.updInfo && N.updInfo() ? " — mise à jour : " + N.updInfo() : ""); p.appendChild(vv); } } catch (x) {}
  }

  /* ---------- notifications du téléphone (APK seulement) ---------- */
  function askNotify() { try { if (N && localStorage.getItem("res27np") !== "1") { localStorage.setItem("res27np", "1"); N.askNotify(); } } catch (e) {} }

  /* chrono : 50 min de travail / 10 min de pause, comme dans l’app ; il sonne même app fermée */
  var lastT;
  function beep() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
      var c = new Ctx(), t = c.currentTime;
      [0, 0.28, 0.56].forEach(function (d) { var o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.22); o.connect(g); g.connect(c.destination); o.start(t + d); o.stop(t + d + 0.24); });
      setTimeout(function () { try { c.close(); } catch (e) {} }, 1500);
    } catch (e) {}
  }
  function tmrSync() {
    var raw = null; try { raw = localStorage.getItem("res27tmr"); } catch (e) {}
    if (raw === lastT) return;
    var prev = null, o = null;
    try { prev = JSON.parse(lastT || "null"); } catch (e) {}
    try { o = JSON.parse(raw || "null"); } catch (e) {}
    var first = lastT === undefined; lastT = raw;
    if (!N) { if (!first && prev && o && prev.run && o.run && prev.m !== o.m) { var x = tmrText(prev.m === "w"); pcShow("tmr" + (+prev.end), x[0], x[1]); } return; }
    try { N.cancel("tmr"); } catch (e) {}
    if (!o || !o.run || !(+o.end > 0) || (o.m !== "w" && o.m !== "r")) { try { if (N.liveClear) N.liveClear(); } catch (e) {} return; }
    var m = o.m, t = +o.end, now = Date.now();
    while (t <= now) { m = m === "w" ? "r" : "w"; t += (m === "w" ? 3000 : 600) * 1000; }   /* comme l'app : rattrape les phases passées */
    try { if (N.live) N.live(phaseLabel(m), t); } catch (e) {}
    for (var i = 0; i < 16; i++) {          /* 16 fins de bloc/pause programmées d'avance : 8 h de chrono sans rouvrir l'app */
      var tx = tmrText(m === "w"), nm2 = m === "w" ? "r" : "w", nend = t + (nm2 === "w" ? 3000 : 600) * 1000;
      try { if (N.chrono) N.chrono("tmr" + i, t, tx[0], tx[1], phaseLabel(nm2), nend); else N.schedule("tmr" + i, t, tx[0], tx[1], "chrono"); } catch (e) {}
      m = nm2; t = nend;
    }
  }
  /* ---------- PC : notifications de Windows tant que l’app est ouverte (même réduite) ---------- */
  /* L'app PC (1.1 et plus) est une petite coque locale qui affiche ce site dans un cadre : elle reçoit
     les notifications par message et les montre avec Windows. Sans coque, on garde le bip du chrono. */
  var BR = { ok: false, org: null }, FRAMED = false;
  try { FRAMED = window.parent !== window; } catch (e) { FRAMED = true; }
  if (!N && FRAMED) {
    window.addEventListener("message", function (e) {
      try {
        if (e.source !== window.parent || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(e.origin)) return;
        if (e.data && e.data.res27 === "shell" && e.data.ok) { BR.ok = true; BR.org = e.origin; }
      } catch (x) {}
    });
    try { window.parent.postMessage({ res27: "hello" }, "*"); } catch (e) {}
  }
  function brShow(id, title, body) {
    if (!BR.ok) return false;
    try { window.parent.postMessage({ res27: "notify", id: id, t: title, b: body }, BR.org); return true; } catch (e) { return false; }
  }
  var PCN = "res27pcn";
  function pcCan() { return !N && typeof Notification !== "undefined"; }
  function pcShow(id, title, body) {
    var done = {}; try { done = JSON.parse(localStorage.getItem(PCN) || "{}"); } catch (e) {}
    if (done[id]) return;
    done[id] = Date.now();
    var now = Date.now(); Object.keys(done).forEach(function (k) { if (now - done[k] > 3 * 86400000) delete done[k]; });
    try { localStorage.setItem(PCN, JSON.stringify(done)); } catch (e) {}
    if (!brShow(id, title, body)) { try { if (pcCan() && Notification.permission === "granted") new Notification(title, { body: body, tag: id, icon: "icon-512.png" }); } catch (e) {} }
    if (id.indexOf("tmr") === 0) beep();      /* la fin d'un bloc ou d'une pause sonne toujours sur le PC */
  }
  function pcAsk() { try { if (!FRAMED && pcCan() && Notification.permission === "default") Notification.requestPermission(); } catch (e) {} }
  function phaseLabel(m) { return m === "w" ? "⏱ Bloc de travail · 50 min" : "☕ Pause · 10 min"; }
  /* bouton « ⏸ Pause » de la notification : met le chrono de l'app en pause */
  function act() {
    try {
      var a = N && N.takeAction ? N.takeAction() : "";
      if (a === "pause" && typeof T != "undefined" && T && T.h) { var g = document.getElementById("go"); if (g) g.click(); }
    } catch (e) {}
  }
  function tmrText(toPause) {
    return toPause ? ["⏸ Pause · 10 min", "Bloc de 50 minutes terminé : pause de 10 minutes."] : ["▶ Au travail · 50 min", "Pause terminée : nouveau bloc de 50 minutes."];
  }
  function pcTick() {
    if (!pcCan()) return;
    var now = Date.now(), o = null;
    try { o = JSON.parse(localStorage.getItem("res27tmr") || "null"); } catch (e) {}
    if (o && o.run && +o.end > 0 && +o.end <= now && now - +o.end < 600000 && (o.m === "w" || o.m === "r")) { var x = tmrText(o.m === "w"); pcShow("tmr" + (+o.end), x[0], x[1]); }
    remList().forEach(function (r) { if (now >= r.at && now - r.at < 600000) pcShow(r.id + "@" + r.at, r.t, r.b); });
  }

  /* rappels : garde (avant le départ), bilan du soir, prières, salle, routine, marche, coucher, impression des résumés ;
     calculés sans rien changer au programme */
  function at(isoDay, hm) { var d = isoDay.split("-"), h = hm.split(":"); return new Date(+d[0], +d[1] - 1, +d[2], +h[0], +h[1], 0, 0).getTime(); }
  /* heure du bilan : lue sur ta journée affichée (aujourd'hui), sinon post-garde 21:30 (21:50 les post-gardes avec salle), repos 22:05 */
  function bilanHM(d, t) {
    try {
      if (typeof realDay == "function" && d === realDay() && typeof cur != "undefined" && cur === d) {
        var rows = document.querySelectorAll(".tline > *");
        for (var i = 0; i < rows.length; i++) { var m = /^\s*(\d\d:\d\d)[^\n]*Bilan du soir/.exec(rows[i].textContent || ""); if (m) return m[1]; }
      }
      if (t === "P") return (typeof RX0 != "undefined" && d >= RX0 && typeof gymEligD == "function" && gymEligD(S, d)) ? "21:50" : "21:30";
    } catch (e) {}
    return t === "P" ? "21:30" : "22:05";
  }
  /* ---------- la journée du programme : prières, salle, routine, marche, coucher ----------
     Mêmes heures que la ligne du temps de l'onglet Jour (calculées avec les fonctions de l'app), sans rien y changer. */
  function hmPlus(x, m) { var a = String(x).split(":").map(Number), v = a[0] * 60 + a[1] + m; return v < 0 ? "" : String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0"); }
  function dayRows(d) {
    var P = getPlan(d); if (!P || !P.t || !Array.isArray(P.blocs)) return [];
    var PT = prTimes(d), gy = gymElig(S, d, P.t, P.tl, P.rest);
    var tr = tlRows(P.t, P.tl, P.rest, gy, P.blocs.some(function (b) { return b.some(function (x) { return x.dx; }); }));
    var rows = d >= RX0 ? rxRows(tr, P.t, P.tl, P.rest, gy, PT.m) : tr, k = iso(d), today = d === realDay();
    return rows.map(function (r, i) {
      var hh = r[0];
      if (r[3]) {
        if (PT[r[3]]) hh = PT[r[3]];
        else {
          var m = /^([fdami])\+(\d+)$/.exec(r[3]), g = /^([GH])(\d+)$/.exec(r[3]);
          if (m) hh = hmPlus(PT[m[1]], +m[2]);
          else if (g) { var b0 = g[1] == "G" ? "16:15" : "17:05", a1 = hmPlus(PT.a, 10); hh = hmPlus(a1 > b0 ? a1 : b0, +g[2]); }
        }
      }
      if (P.t == "R" && !P.tl && /^Bloc 7/.test(r[1]) && hmPlus(PT.m, 45) > hh) hh = hmPlus(PT.m, 45);
      if (today && r[2] != "b" && typeof dsSh == "function") hh = dsSh(k, r, hh, P.t);   /* « Je commence maintenant » (jamais les prières ni le coucher) */
      return { hh: hh, l: r[1], k: r[2], key: r[3] || "", i: i };
    }).sort(function (a, b) { return a.hh < b.hh ? -1 : a.hh > b.hh ? 1 : a.i - b.i; });
  }
  /* sur le téléphone, chaque sorte de rappel garde sa place : le suivant remplace le précédent (pas d'accumulation) */
  function jh(x) { var h = 0; for (var i = 0; i < x.length; i++) h = (31 * h + x.charCodeAt(i)) | 0; return h; }
  function slotId(id, slot) { return id + String.fromCharCode(0x100 + ((slot - 31 * jh(id)) & 0xff)); }
  var SL = { P: 0x20, T: 0x21, S: 0x22, I: 0x23 }, PRN = { f: "Fajr", d: "Dhuhr", a: "Asr", m: "Maghrib", i: "Isha" };
  function prName(l) { return /^Jumu/.test(l) ? "Jumu’a" : String(l).split(" ")[0]; }

  function remList() {
    var L = [];
    try {
      if (typeof S == "undefined" || !S || typeof ty != "function" || typeof realDay != "function" || typeof iso != "function" || typeof dn != "function") return L;
      if (typeof TEST != "undefined" && TEST) return L;
      var r0 = realDay(), ex = S.exam ? dn(S.exam) : r0 + 8;
      for (var i = 0; i < 8 && r0 + i < ex; i++) {
        var d = r0 + i, k = iso(d), t;
        try { t = ty(S, d); } catch (e) { continue; }
        if (t === "G") {
          var names = "";
          try { if (S.grs && S.grs.k === k && Array.isArray(S.grs.l) && typeof C != "undefined") names = S.grs.l.map(function (c) { return C[c] && C[c].c; }).filter(Boolean).join(" · "); } catch (e) {}
          L.push({ id: "remG" + i, at: at(k, "15:00"), t: "🏥 Garde aujourd’hui · départ 16 h",
            b: names ? "Imprime tes résumés avant de partir : " + names + "." : "Ouvre l’app : tes résumés à imprimer avant de partir." });
        } else {
          L.push({ id: "remB" + i, at: at(k, bilanHM(d, t)), t: "🌙 Bilan du soir", b: "Coche ce que tu as fait aujourd’hui : l’app reporte le reste." });
        }
        var add = function (id, hm, tt, bb, slot) { if (/^\d\d:\d\d$/.test(hm)) L.push({ id: slotId(id, slot), at: at(k, hm), t: tt, b: bb }); };
        var R = []; try { R = dayRows(d); } catch (e) {}
        var have = {};
        R.forEach(function (r) {
          if (r.k === "p") { have[r.key] = 1; add("remP" + i + r.key, r.hh, "🕌 " + prName(r.l) + " · " + r.hh, / · /.test(r.l) ? r.l : "C’est l’heure de la prière.", SL.P); }
          else if (r.k === "g") add("remT" + i + "g" + r.i, hmPlus(r.hh, -15), "🏋️ Salle à " + r.hh, "Dans 15 min : prépare ton sac.", SL.T);
          else if (r.k === "w" && /^Routine Rx Training/.test(r.l)) add("remT" + i + "w" + r.i, r.hh, "🤸 Routine Rx Training", r.l, SL.T);
          else if (r.k === "k") add("remT" + i + "k" + r.i, r.hh, "🚶 " + r.l.split(" · ")[0], r.l, SL.T);
          else if (/^Sommeil$/.test(r.l) && r.hh >= "20:00") add("remS" + i, hmPlus(r.hh, -30), "🌙 Prépare-toi à dormir", "Écrans éteints, lumière douce : au lit à " + r.hh + ".", SL.S);
        });
        try {   /* à la garde : les prières de la nuit et du matin, qui ne sont pas dans la journée du programme */
          var PT = prTimes(d), gk = t === "G" ? ["m", "i"] : t === "P" ? ["f"] : [];
          gk.forEach(function (key) { if (!have[key]) add("remP" + i + key, PT[key], "🕌 " + PRN[key] + " · " + PT[key], "À la garde : c’est l’heure de la prière.", SL.P); });
        } catch (e) {}
        if (t === "G") {
          var nm = "";
          try { if (S.grs && S.grs.k === k && Array.isArray(S.grs.l) && typeof C != "undefined") nm = S.grs.l.map(function (c) { return C[c] && C[c].c; }).filter(Boolean).join(" · "); } catch (e) {}
          add("remI" + i, "09:00", "🖨️ Garde aujourd’hui : imprime tes résumés", nm ? nm + "." : "Ouvre l’app : la carte « Résumés pour ta garde » te donne la liste.", SL.I);
        } else {
          try { if (ty(S, d + 1) === "G") add("remV" + i, "20:00", "🖨️ Garde demain", "Prévois l’impression de tes résumés : la liste sera dans l’app demain matin.", SL.I); } catch (e) {}
        }
      }
    } catch (e) {}
    return L;
  }
  function remSync() {
    if (!N) return;
    try {
      if (typeof S == "undefined" || !S || (typeof TEST != "undefined" && TEST)) return;
      var all = remList(), sig = (N.version ? N.version() : "") + "|" + JSON.stringify(all);
      if (localStorage.getItem("res27remsig") === sig) return;    /* rien n'a changé : on ne reprogramme pas tout */
      N.cancel("rem");
      var now = Date.now();
      all.forEach(function (r) { if (r.at > now) N.schedule(r.id, r.at, r.t, r.b, "rappels"); });
      try { localStorage.setItem("res27remsig", sig); } catch (e) {}
    } catch (e) {}
  }

  /* ---------- sauvegarde automatique : une par jour, 14 jours gardés (sur l'appareil, et en ligne quand la synchro est branchée) ---------- */
  var BKN = 14;
  function dayKey() { return new Date().toLocaleDateString("sv-SE"); }
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open("res27bk", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("b"); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); };
    });
  }
  function idbDo(mode, f) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction("b", mode), out = f(tx.objectStore("b"));
        tx.oncomplete = function () { db.close(); res(out && out.v); }; tx.onerror = function () { db.close(); rej(tx.error); };
      });
    });
  }
  function bkList() {
    return idbDo("readonly", function (st) {
      var o = { v: [] }; var rq = st.openCursor();
      rq.onsuccess = function () { var c = rq.result; if (c) { o.v.push({ k: String(c.key), n: c.value && c.value.n, at: c.value && c.value.at }); c.continue(); } };
      return o;
    });
  }
  function bkGet(k) { return idbDo("readonly", function (st) { var o = { v: null }; var rq = st.get(k); rq.onsuccess = function () { o.v = rq.result; }; return o; }); }
  function bkSnap(k) {
    if (typeof S == "undefined" || !S || (typeof TEST != "undefined" && TEST) || typeof packTxt != "function" || !S.sess || !S.sess.length) return Promise.resolve(false);
    var json = JSON.stringify(Object.assign({}, S, { pend: {} })), n = S.sess.length;      /* même contenu que « Exporter » */
    return packTxt(json).then(function (t) {
      return idbDo("readwrite", function (st) { st.put({ t: t, at: Date.now(), n: n }, k); }).then(function () {
        return bkList().then(function (L) {
          var days = L.filter(function (x) { return /^\d{4}-\d\d-\d\d$/.test(x.k); }).sort(function (x, y) { return x.k < y.k ? -1 : 1; });
          var imp = L.filter(function (x) { return / avant import /.test(x.k); }).sort(function (x, y) { return x.k < y.k ? -1 : 1; });
          var old = days.slice(0, Math.max(0, days.length - BKN)).concat(imp.slice(0, Math.max(0, imp.length - 3)));
          return old.length ? idbDo("readwrite", function (st) { old.forEach(function (x) { st.delete(x.k); }); }) : null;
        }).then(function () { bkCloud(k, t); return true; });
      });
    }).catch(function () { return false; });
  }
  function bkDaily() {
    try {
      var k = dayKey(); if (localStorage.getItem("res27bkd") === k) return;
      bkSnap(k).then(function (ok) { if (ok) { try { localStorage.setItem("res27bkd", k); } catch (e) {} bkUI(); } });
    } catch (e) {}
  }
  /* copie en ligne (quand ton compte est connecté) : users/{toi}/bk/{jour} */
  function bkCloud(k, t) {
    if (!CONFIGURED || !A || !/^\d{4}-\d\d-\d\d$/.test(k)) return;
    var base2 = FSB + "projects/" + CFG.projectId + "/databases/(default)/documents/users/" + encodeURIComponent(A.uid) + "/bk";
    fsReq("PATCH", base2 + "/" + k + "?currentDocument.exists=false", { fields: { j: { stringValue: t } } }).catch(function () {}).then(function () {
      return fsReq("GET", base2 + "?pageSize=100&mask.fieldPaths=n");
    }).then(function (j) {
      var ids = ((j && j.documents) || []).map(function (d) { return d.name.split("/").pop(); }).sort();
      return Promise.all(ids.slice(0, Math.max(0, ids.length - BKN)).map(function (id) { return fsReq("DELETE", base2 + "/" + id).catch(function () {}); }));
    }).catch(function () {});
  }
  /* avant chaque import, une copie de sécurité de ta progression actuelle */
  document.addEventListener("click", function (e) {
    try {
      var b = e.target && e.target.closest && e.target.closest("#im");
      if (b && b.dataset.arm) { var d = new Date(); bkSnap(dayKey() + " avant import " + String(d.getHours()).padStart(2, "0") + "h" + String(d.getMinutes()).padStart(2, "0")).then(bkUI); }
    } catch (x) {}
  }, true);
  function fmtK(k) { var m = /^(\d{4})-(\d\d)-(\d\d)(.*)$/.exec(k); if (!m) return k; var j = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."][new Date(+m[1], +m[2] - 1, +m[3]).getDay()]; return j + " " + m[3] + "/" + m[2] + (m[4] ? " ·" + m[4] : ""); }
  function bkUI() {
    var jx = document.getElementById("jx"); if (!jx) return;
    var box = document.getElementById("rsbk");
    if (!box) {
      box = document.createElement("div"); box.id = "rsbk"; box.style.marginTop = "12px";
      box.innerHTML = '<p style="margin:0 0 6px"><b>🗂 Sauvegardes automatiques</b><br><span class="mu">Une par jour, gardées 14 jours, plus une copie avant chaque import. Pour revenir en arrière : choisis, touche « Préparer », puis « Importer » deux fois.</span></p>' +
        '<select id="rsbks" aria-label="Sauvegarde à restaurer" style="max-width:100%"></select> <button class="btn" id="rsbkg" type="button">Préparer</button>';
      jx.parentNode.insertBefore(box, jx.nextSibling);
      box.querySelector("#rsbkg").onclick = function () {
        var k = box.querySelector("#rsbks").value; if (!k) return;
        bkGet(k).then(function (v) {
          if (!v || !v.t) return;
          jx.value = v.t;
          try { jx.dispatchEvent(new Event("input", { bubbles: true })); } catch (x) {}
          var im = document.getElementById("im"); if (im) im.scrollIntoView({ block: "center" });
          try { toast("Sauvegarde du " + fmtK(k) + " prête : touche « Importer » deux fois."); } catch (x) {}
        });
      };
    }
    bkList().then(function (L) {
      L.sort(function (x, y) { return x.k < y.k ? 1 : -1; });
      var sel = box.querySelector("#rsbks");
      sel.innerHTML = L.length ? L.map(function (x) { return '<option value="' + x.k.replace(/"/g, "") + '">' + fmtK(x.k) + (x.n ? " · " + x.n + " séances" : "") + "</option>"; }).join("") : '<option value="">Première sauvegarde demain matin</option>';
    }).catch(function () {});
  }

  /* ---------- temps d'étude compté par le chrono ---------- */
  /* On suit les blocs de travail du chrono (même app fermée : le chrono avance tout seul), jour par jour.
     Les minutes vont dans « Minutes d’étude » du bilan du soir, sauf si tu y as écrit autre chose toi-même. */
  var LSW = "res27wk", CAP = 4 * 3600e3;
  function wkLoad() { try { return JSON.parse(localStorage.getItem(LSW) || "null") || { d: {}, s: null, af: {} }; } catch (e) { return { d: {}, s: null, af: {} }; } }
  function wkSave(w) { try { localStorage.setItem(LSW, JSON.stringify(w)); } catch (e) {} }
  function wkAdd(w, a, b) {
    while (a < b) {
      var d = new Date(a), next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(), e = Math.min(b, next), k = d.toLocaleDateString("sv-SE");
      w.d[k] = (w.d[k] || 0) + (e - a) / 1000; a = e;
    }
  }
  function wkTick() {
    var w = wkLoad(), now = Date.now(), o = null;
    try { o = JSON.parse(localStorage.getItem("res27tmr") || "null"); } catch (e) {}
    var sp = w.s;
    if (sp && sp.run && +sp.end > 0 && (sp.m === "w" || sp.m === "r") && now > sp.t) {
      var from = sp.t, to = Math.min(now, sp.t + CAP), m = sp.m, e = +sp.end;
      while (e <= from) { m = m === "w" ? "r" : "w"; e += (m === "w" ? 3000 : 600) * 1000; }
      var t = from;
      while (t < to) { var seg = Math.min(e, to); if (m === "w") wkAdd(w, t, seg); if (seg >= to) break; t = e; m = m === "w" ? "r" : "w"; e = t + (m === "w" ? 3000 : 600) * 1000; }
    }
    w.s = o ? { t: now, run: !!o.run, m: o.m, end: +o.end } : null;
    var lim = new Date(now - 90 * 86400e3).toLocaleDateString("sv-SE");
    Object.keys(w.d).forEach(function (k) { if (k < lim) delete w.d[k]; });
    wkSave(w);
    return w;
  }
  /* Téléphone + PC : chaque appareil publie ses propres minutes (users/{uid}/wk/{appareil}) ;
     le chiffre du jour est la somme des appareils. Un chiffre que tu as écrit toi-même n'est jamais changé,
     et le total ne fait que monter. */
  var LSD = "res27dev", LSWC = "res27wkc", LSWP = "res27wkp";
  function wkDev() {
    var d = null;
    try { d = localStorage.getItem(LSD); if (!d) { d = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); localStorage.setItem(LSD, d); } } catch (e) { d = "d0"; }
    return d;
  }
  function wkOn() { return CONFIGURED && !!A && !(typeof TEST != "undefined" && TEST); }
  function wkBase() { return FSB + "projects/" + CFG.projectId + "/databases/(default)/documents/users/" + encodeURIComponent(A.uid) + "/wk"; }
  function wkMins(w, k) { return Math.round((w.d[k] || 0) / 60); }
  function wkCache() { try { return JSON.parse(localStorage.getItem(LSWC) || "null") || { v: {}, rt: 0 }; } catch (e) { return { v: {}, rt: 0 }; } }
  function wkMine(w) {
    var lim = new Date(Date.now() - 14 * 86400e3).toLocaleDateString("sv-SE"), d = {}, af = {};
    Object.keys(w.d || {}).forEach(function (k) { var m = wkMins(w, k); if (k >= lim && m > 0) d[k] = m; });
    Object.keys(w.af || {}).forEach(function (k) { if (k >= lim) af[k] = w.af[k]; });
    return { d: d, af: af };
  }
  function wkPush(force) {
    if (!wkOn()) return Promise.resolve();
    var me = wkMine(wkLoad()), last = null, k = new Date().toLocaleDateString("sv-SE");
    try { last = JSON.parse(localStorage.getItem(LSWP) || "null"); } catch (e) {}
    var a = (me.d[k] || 0), b = last ? (last.d[k] || 0) : 0;
    var changed = !last || JSON.stringify(last.af) !== JSON.stringify(me.af) ||
      Object.keys(me.d).some(function (x) { return x !== k && last.d[x] !== me.d[x]; }) || a - b >= 5 || (force && a !== b);
    if (!changed) return Promise.resolve();
    return fsReq("PATCH", wkBase() + "/" + wkDev(), { fields: { j: { stringValue: JSON.stringify({ d: me.d, af: me.af, at: Date.now() }) } } }).then(function () {
      try { localStorage.setItem(LSWP, JSON.stringify(me)); } catch (e) {}
    }).catch(function () {});
  }
  function wkPull(force) {
    var c = wkCache();
    if (!wkOn() || (!force && Date.now() - c.rt < 120000)) return Promise.resolve(c);
    return fsReq("GET", wkBase() + "?pageSize=50").then(function (j) {
      var v = {}, me = wkDev();
      ((j && j.documents) || []).forEach(function (doc) {
        var id = doc.name.split("/").pop(); if (id === me) return;
        try { var o = JSON.parse(doc.fields.j.stringValue); v[id] = { d: o.d || {}, af: o.af || {}, at: +o.at || 0 }; } catch (e) {}
      });
      c = { v: v, rt: Date.now() }; try { localStorage.setItem(LSWC, JSON.stringify(c)); } catch (e) {}
      return c;
    }).catch(function () { return c; });
  }
  function wkApply(c, force) {
    try {
      if (typeof S == "undefined" || !S || (typeof TEST != "undefined" && TEST)) return;
      var k = iso(realDay()); if (k !== new Date().toLocaleDateString("sv-SE")) return;
      var w = wkLoad(), tot = wkMins(w, k), autos = {};
      if (w.af[k] != null) autos[String(w.af[k])] = 1;
      if (wkOn()) Object.keys((c && c.v) || {}).forEach(function (id) { var o = c.v[id]; tot += +(o.d && o.d[k]) || 0; if (o.af && o.af[k] != null) autos[String(o.af[k])] = 1; });
      var L = S.log && S.log[k], cur0 = L && L.m != null ? String(L.m) : "";
      var mine = cur0 === "" || autos[cur0] === 1, up = tot - (+cur0 || 0);
      if (tot > 0 && mine && up > 0 && (force || cur0 === "" || up >= 5)) {
        var lm = document.getElementById("lm");
        if (lm && typeof cur != "undefined" && cur === realDay()) {
          lm.value = String(tot); lm.dispatchEvent(new Event("input", { bubbles: true }));   /* même chemin que si tu l'écrivais */
          w.af[k] = tot; wkSave(w);
        }
      }
      wkChart();
    } catch (e) {}
  }
  function wkFill(force) {
    try {
      if (typeof S == "undefined" || !S || (typeof TEST != "undefined" && TEST) || typeof realDay != "function" || typeof iso != "function") return;
      wkTick();
      wkApply(wkCache(), force);                                   /* tout de suite avec ce qu'on sait déjà */
      if (wkOn()) wkPull(force).then(function (c) { wkApply(c, force); return wkPush(force); }).catch(function () {});
    } catch (e) {}
  }
  function wkChart() {
    try {
      var lm = document.getElementById("lm"); if (!lm || typeof S == "undefined" || !S || typeof realDay != "function" || typeof iso != "function") return;
      var box = document.getElementById("rswk");
      if (!box) { box = document.createElement("div"); box.id = "rswk"; box.style.marginTop = "10px"; lm.parentNode.insertBefore(box, lm.nextSibling); }
      var r0 = realDay(), D = [], max = 60, tot = 0, nd = 0;
      for (var i = 6; i >= 0; i--) { var k = iso(r0 - i), v = +((S.log && S.log[k] && S.log[k].m) || 0); D.push({ k: k, v: v }); tot += v; if (v > 0) nd++; if (v > max) max = v; }
      var W = 280, H = 96, bw = 28, gap = (W - 7 * bw) / 6, J = ["D", "L", "M", "M", "J", "V", "S"];
      var bars = D.map(function (x, i) {
        var h = Math.round((H - 30) * x.v / max), X = Math.round(i * (bw + gap)), Y = H - 16 - h, p = x.k.split("-"), dj = J[new Date(+p[0], +p[1] - 1, +p[2]).getDay()];
        return '<rect x="' + X + '" y="' + Y + '" width="' + bw + '" height="' + Math.max(h, 2) + '" rx="5" fill="' + (i === 6 ? "var(--ac)" : "color-mix(in srgb,var(--ac) 45%,transparent)") + '"/>' +
          (x.v ? '<text x="' + (X + bw / 2) + '" y="' + (Y - 4) + '" text-anchor="middle" font-size="10" fill="var(--mu)">' + (x.v >= 60 ? Math.floor(x.v / 60) + "h" + String(x.v % 60).padStart(2, "0") : x.v) + "</text>" : "") +
          '<text x="' + (X + bw / 2) + '" y="' + (H - 2) + '" text-anchor="middle" font-size="11" fill="var(--mu)">' + dj + "</text>";
      }).join("");
      var hm = function (m) { return Math.floor(m / 60) + " h " + String(Math.round(m % 60)).padStart(2, "0"); };
      box.innerHTML = '<p class="mu" style="margin:0 0 4px">⏱ <b>Temps d’étude, 7 derniers jours</b> · total ' + hm(tot) + (nd ? " · moyenne " + hm(tot / nd) + " par jour travaillé" : "") + '</p>' +
        '<svg viewBox="0 0 ' + W + " " + H + '" width="100%" style="max-width:340px;display:block" role="img" aria-label="Minutes d’étude des 7 derniers jours">' + bars + "</svg>" +
        '<p class="mu" style="margin:4px 0 0;font-size:12.5px">Compté par le chrono (blocs de 50 min). Tu peux corriger le chiffre du jour : il ne sera plus changé.</p>';
    } catch (e) {}
  }

  /* ---------- démarrage ---------- */
  /* ---------- chrono partagé : le téléphone et le PC suivent le même chrono ----------
     Chaque geste sur le chrono (Démarrer, Pause, Reprendre, ↺, ou « Pause » de la notification) crée un repère
     {m, s, end, run, reset, at, dev} enregistré en ligne (users/{uid}/tmr/now). Les autres appareils l'adoptent,
     puis chacun déroule le même enchaînement 50 min / 10 min à partir de ce repère : rien n'est écrit aux
     changements automatiques de phase. Sans compte (ou en essai), le chrono reste comme avant. */
  var LSTA = "res27tmrA", tmA = null, tmPollT = 0, tmBusy = false;
  function tmOn() {
    return wkOn() && typeof T != "undefined" && !!T && typeof tSave == "function" && typeof show == "function" && typeof window.tick == "function";
  }
  function tmLoad() { try { return JSON.parse(localStorage.getItem(LSTA) || "null"); } catch (e) { return null; } }
  function tmStore(a) { tmA = a; try { localStorage.setItem(LSTA, JSON.stringify(a)); } catch (e) {} }
  function tmUrl() { return FSB + "projects/" + CFG.projectId + "/databases/(default)/documents/users/" + encodeURIComponent(A.uid) + "/tmr/now"; }
  function tmPush(a) { return wkOn() ? fsReq("PATCH", tmUrl(), { fields: { j: { stringValue: JSON.stringify(a) } } }).catch(function () {}) : Promise.resolve(); }
  function tmMark() {
    try {
      if (!tmOn()) return;
      var raw = null; try { raw = localStorage.getItem("res27tmr"); } catch (e) {}
      var a = { run: !!T.h, m: T.m === "r" ? "r" : "w", s: Math.max(0, Math.round(+T.s || 0)), end: +T.end || 0, reset: !raw, at: Date.now(), dev: wkDev() };
      tmStore(a); tmPush(a);
    } catch (e) {}
  }
  function tmCanon(a, now) {
    var m = a.m === "r" ? "r" : "w", end = +a.end, g = 0;
    while (now > end && g++ < 1000) { m = m === "w" ? "r" : "w"; end += (m === "w" ? 3000 : 600) * 1000; }
    return { m: m, end: end, s: Math.max(0, Math.round((end - now) / 1000)) };
  }
  function tmTexts(go) {
    var g = document.getElementById("go"), n = document.getElementById("nwgo");
    if (g) g.textContent = go;
    if (n) n.textContent = T.h ? "Mettre le chrono en pause" : "Démarrer le chrono";
  }
  function tmAlign() {   /* met le chrono de cet appareil sur le repère (sans rien changer s'il y est déjà) */
    try {
      if (!tmOn() || !tmA) return;
      var a = tmA, raw = null;
      if (a.run && +a.end > 0) {
        var c = tmCanon(a, Date.now());
        if (!T.h || T.m !== c.m || Math.abs((+T.end || 0) - c.end) > 1500) {
          clearInterval(T.h); T.m = c.m; T.end = c.end; T.s = c.s; T.h = setInterval(window.tick, 1000);
          tmTexts("Pause"); tSave(); show();
        }
      } else if (a.reset) {
        try { raw = localStorage.getItem("res27tmr"); } catch (e) {}
        if (T.h || raw || T.m !== "w" || T.s !== 3000) {
          clearInterval(T.h); T.h = 0; T.m = "w"; T.s = 3000; T.end = 0;
          try { localStorage.removeItem("res27tmr"); } catch (e) {}
          tmTexts("Démarrer"); show();
        }
      } else {
        var m = a.m === "r" ? "r" : "w", s = Math.max(0, Math.round(+a.s || 0));
        if (T.h || T.m !== m || Math.abs(T.s - s) > 1) {
          clearInterval(T.h); T.h = 0; T.m = m; T.s = s;
          tmTexts(s < (m === "w" ? 3000 : 600) ? "Reprendre" : "Démarrer"); tSave(); show();
        }
      }
    } catch (e) {}
  }
  function tmPull(force) {   /* lit le repère en ligne : toutes les 10 s quand l'app est à l'écran, tout de suite au retour */
    if (!wkOn() || tmBusy) return Promise.resolve();
    if (!force && (Date.now() - tmPollT < 10000 || document.visibilityState === "hidden")) return Promise.resolve();
    tmPollT = Date.now(); tmBusy = true;
    return fsReq("GET", tmUrl().replace(/\/now$/, "") + "?pageSize=5").then(function (j) {   /* même lecture (liste) que le reste de la synchro */
      var r = null;
      ((j && j.documents) || []).forEach(function (doc) { if (/\/now$/.test(doc.name)) { try { r = JSON.parse(doc.fields.j.stringValue); } catch (e) {} } });
      if (!r || !r.at) return;
      var l = tmA || tmLoad();
      if (!l || r.at > l.at) { tmStore(r); tmAlign(); }
      else if (l.at > r.at && l.dev === wkDev()) tmPush(l);   /* notre geste, plus récent, n'est pas arrivé en ligne : on le renvoie */
    }).catch(function () {}).then(function () { tmBusy = false; });
  }
  document.addEventListener("click", function (e) {
    try { var b = e.target && e.target.closest && e.target.closest("#go,#rs"); if (b) setTimeout(tmMark, 0); } catch (x) {}
  }, true);

  function boot() {
    try { document.title = "Résidanat 2027"; } catch (e) {}
    tmA = tmLoad();
    acct(); if (A || !CONFIGURED) setTimeout(askNotify, 3000);
    tmrSync(); setInterval(function () { tmAlign(); tmPull(false); tmrSync(); wkTick(); }, 2000); setTimeout(function () { tmPull(true); }, 1500);
    setTimeout(act, 900);
    /* « l'app a bien démarré » : confirmé dès que le programme est affiché (avant : après 6 s, et une app refermée
       plus tôt faisait croire au téléphone que la nouvelle version ne marchait pas → retour à l'ancienne) */
    (function bootOk(n) {
      try { if (N && N.bootOk && document.querySelector(".tabs") && typeof S != "undefined" && S && typeof render == "function") { N.bootOk(); return; } } catch (e) {}
      if (n < 40) setTimeout(function () { bootOk(n + 1); }, 500);
    })(0);
    setTimeout(function () { bkUI(); bkDaily(); }, 15000); setInterval(bkDaily, 1800000);
    setTimeout(function () { wkFill(true); }, 2500); setInterval(function () { wkFill(false); }, 30000);
    setTimeout(remSync, 4000); setInterval(remSync, 600000);
    if (pcCan()) { setInterval(pcTick, 20000); document.addEventListener("click", function once() { document.removeEventListener("click", once, true); pcAsk(); }, true); }
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") { tmrSync(); remSync(); wkFill(true); } else { acct(); act(); tmPull(true); wkFill(true); bkDaily(); } });
    if (!N && CONFIGURED && "serviceWorker" in navigator && location.protocol === "https:") { try { navigator.serviceWorker.register("sw.js").catch(function () {}); } catch (e) {} }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  function back() {
    try {
      if (document.getElementById("rsl")) return false;
      var nf = document.getElementById("nf"), nts = document.getElementById("nts");
      if ((nf && !nf.hidden) || (nts && !nts.hidden)) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; }
      if (typeof tab != "undefined" && tab !== "a") { var j = document.querySelector('.tabs button[data-t="a"]'); if (j) { j.click(); return true; } }
    } catch (e) {}
    return false;
  }
  /* copie dans le presse-papiers par le téléphone lui-même (les apps Android bloquent souvent la copie web) */
  if (N && typeof N.copy === "function" && navigator.clipboard) {
    try {
      Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: function (t) { try { N.copy(String(t)); return Promise.resolve(); } catch (e) { return Promise.reject(e); } } });
      Object.defineProperty(navigator.clipboard, "write", { configurable: true, value: function (items) {
        try { var it = items && items[0]; if (!it || !it.getType) return Promise.reject(new Error("rien à copier"));
          return Promise.resolve(it.getType("text/plain")).then(function (b) { return b.text(); }).then(function (t) { N.copy(t); });
        } catch (e) { return Promise.reject(e); } } });
    } catch (e) {}
  }
  window.RES_APP = { version: 6, dayRows: dayRows, slotOf: function (id) { return 1000 + (jh(id) & 0xff); }, signedIn: function () { return !!A; }, tmPull: tmPull, tmAlign: tmAlign, tmAnchor: function () { return tmA; }, wkPush: wkPush, wkPull: wkPull, wkDev: wkDev, bridge: function () { return { framed: FRAMED, ok: BR.ok, org: BR.org }; }, remSync: remSync, tmrSync: tmrSync, pcTick: pcTick, remList: remList, back: back, act: act, bkSnap: bkSnap, bkList: bkList, bkDaily: bkDaily, wkTick: wkTick, wkFill: wkFill };
})();
