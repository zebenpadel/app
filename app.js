/* =====================================================================
   ZEBEN · Mi Plan
   App para atletas (su plan, su progreso) y para el entrenador (fichas).
   ===================================================================== */
"use strict";

// ---------- Configuración (te la relleno yo cuando me envíes las claves) ----------
const CONFIG = {
  SUPABASE_URL: "https://yjuughhddnpweupdwqlp.supabase.co",          // https://xxxx.supabase.co
  SUPABASE_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlqdXVnaGhkZG5wd2V1cGR3cWxwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE5MTI5MDgsImV4cCI6MjEwNzQ4ODkwOH0.T5tMNGOM-Bpri-asztWArEYQ-ZC3-nYyaz1xKAD5fOE",          // clave anon / publishable (es pública)
  TURNSTILE_SITE_KEY: "",    // Site Key de Cloudflare Turnstile (pública)
};

const EMAIL_DOMAIN = "zeben-app.com";
const SIDES = ["Derecha (drive)", "Izquierda (revés)", "Ambas"];
const DAY_KEYS = ["fuerza", "explo", "agil"];

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const todayISO = () => {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Atlantic/Canary" }));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const fmtDate = (d) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "");
const initials = (n) => (n || "?").trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join("").toUpperCase();
const imc = (a) => (a.weight_kg && a.height_cm) ? (a.weight_kg / ((a.height_cm / 100) ** 2)).toFixed(1) : "—";
const store = { get(k, f) { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (_) { return f; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };

function normPhone(v) {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.startsWith("0034")) d = d.slice(4);
  else if (d.length === 11 && d.startsWith("34")) d = d.slice(2);
  return /^[6789]\d{8}$/.test(d) ? d : null;
}
const emailOf = (phone) => `${phone}@${EMAIL_DOMAIN}`;
const passwordOf = (phone, pin) => `zb-${pin}-${phone}`;

// Sesiones hechas: las del plan (sessions_done) y las de carrera añadidas al plan (run_done)
// Con fecha de inicio (custom.start), el plan da la vuelta cada 8 semanas: lo marcado en la vuelta anterior
// no cuenta como hecho en la nueva (se guarda como «antiguo» para poder volver a marcarlo).
let staleDone = new Set();
const STALE = {};   // por atleta: «semana-día» hechas en la vuelta anterior (para ver la semana pasada)
function cycleStartISO(who) {
  const st = who?.custom?.start; if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(st)) return null;
  const [y, m, d] = st.split("-").map(Number), s0 = new Date(y, m - 1, d);
  const n = Math.max(0, Math.floor((mondayOf() - s0) / (7 * 864e5))), c = new Date(s0); c.setDate(c.getDate() + Math.floor(n / 8) * 56);
  return isoDay(c);
}
async function doneRowsFor(id, who) {
  const [a, b] = await Promise.all([q(sb.from("sessions_done").select("*").eq("user_id", id)), q(sb.from("run_done").select("*").eq("user_id", id)).catch(() => [])]);
  const w0 = who || (typeof athletes !== "undefined" && athletes.find?.((x) => x.id === id)) || (me?.id === id ? me : null);
  const rows = [...a, ...(b || [])], cs = cycleStartISO(w0);
  if (!cs) return rows;
  // Semana del plan por calendario: en la 2.ª vuelta (o más), lo marcado en semanas que aún no han llegado es de la vuelta anterior
  const [y, m, d] = w0.custom.start.split("-").map(Number), nW = Math.max(0, Math.floor((mondayOf() - new Date(y, m - 1, d)) / (7 * 864e5)));
  const lap = Math.floor(nW / 8), curCal = (nW % 8) + 1;
  const out = [];
  rows.forEach((r) => { const dt = String(r.created_at || r.done_at || r.at || "").slice(0, 10); if ((dt && dt < cs) || (lap >= 1 && +r.week > curCal)) { (STALE[id] = STALE[id] || new Set()).add(`${r.week}-${r.day}`); if (id === me?.id) staleDone.add(`${r.week}-${r.day}`); } else out.push(r); });
  return out;
}
// Enlaces de vídeo: el que haya pegado el entrenador para ese ejercicio; si no, YouTube o una búsqueda
const VID_OK = /^https:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be|instagram\.com|tiktok\.com|vimeo\.com|drive\.google\.com)\//i;
const VIDS = {}; let vidsState = 0;   // 0 sin cargar · 1 cargando · 2 cargados
// Tu vídeo se guarda por NOMBRE del ejercicio («n:nombre»): vale para todos los atletas y en todos los programas donde salga.
const vKey = (q, name) => (name ? "n:" + String(name).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 150) : String(q || ""));
const vMine = (q, name) => { const k = vKey(q, name); return VIDS[k] && VID_OK.test(VIDS[k]) ? VIDS[k] : VIDS[String(q || "")] && VID_OK.test(VIDS[String(q || "")]) ? VIDS[String(q || "")] : ""; };
function videoUrl(q, name) {
  q = String(q || "");
  if (VID_OK.test(q)) return q;   // enlace directo (el de un ejercicio personalizado de un atleta)
  const m = vMine(q, name); if (m) return m;
  return "https://www.youtube.com/results?search_query=" + encodeURIComponent(q);
}
const vid = (q, name) => `<a class="vid" data-q="${esc(vKey(q, name))}" href="${esc(videoUrl(q, name))}" target="_blank" rel="noopener noreferrer">▶ Ver vídeo${vMine(q, name) && me?.is_admin ? " ★" : ""}</a>${me?.is_admin ? `<button type="button" class="vid-edit" data-vedit="${esc(vKey(q, name))}" data-vold="${esc(String(q || ""))}" data-vname="${esc(name || q || "")}" aria-label="Poner mi vídeo para este ejercicio">✏️ Mi vídeo</button>` : ""}`;

// ---------- Estado ----------
let sb = null;
let me = null;        // mi ficha
let P = null;         // programa (solo si estoy activo)
let viewAs = null, viewDone = {}, viewKey = "", lastViewed = null;
// Carrera extra (5 o 10 km) que el entrenador añade a atletas de Musculación: custom.addon = { prog: 6|7, n: 1–3 }
let addonView = false, addonRender = false; const ADDON_P = {};
const addonOf = (a) => { const x = a?.custom?.addon; return x && [6, 7].includes(+x.prog) ? { prog: +x.prog, n: Math.min(3, Math.max(1, +x.n || 2)) } : null; };   // el entrenador ve "Mi plan" como un atleta concreto
let planProg = 1;     // programa que se ve en "Mi plan" (el entrenador puede mirar cualquiera)
const PROGRAMS = { 1: "Pádel", 2: "HYROX", 3: "Mantente activo", 4: "Musculación", 5: "Post parto", 6: "Carrera 5 km", 7: "Carrera 10 km", 8: "Strongman" };
const progName = (id) => PROGRAMS[id] || "Pádel";
const PROG_ICON = { 1: "🎾", 2: "🏋️", 3: "🌿", 4: "💪", 5: "🤱", 6: "🏃", 7: "🏃", 8: "🪨" };
// Portada: el atleta ve debajo del logo la modalidad que ha elegido (y la carrera extra si la tiene)
function setModality() {
  const el = $("#sub"); if (!el) return;
  if (!el.dataset.orig) el.dataset.orig = el.textContent;
  if (!me || me.is_admin) { el.hidden = true; return; }
  const id = myProg(), ad = typeof addonOf === "function" ? addonOf(me) : null;
  const pill = (pid) => `<span style="display:inline-flex;align-items:center;gap:6px;background:var(--ball);color:var(--ball-ink);border-radius:999px;padding:4px 12px;font:800 13px var(--body);letter-spacing:.06em;text-transform:uppercase">${PROG_ICON[pid] || ""} ${esc(progName(pid))}</span>`;
  el.innerHTML = `<span style="display:inline-flex;flex-wrap:wrap;gap:6px;align-items:center">${pill(id)}${ad ? pill(ad.prog) : ""}</span>`;
  el.hidden = false;
}
const myProg = () => (PROGRAMS[me?.program_id] ? me.program_id : 1);
async function loadProgram(id) { const row = await q(sb.from("program").select("data").eq("id", id).maybeSingle()); return row?.data || null; }
let tab = "plan";
let done = {};        // sesiones hechas "semana-dia"
let week = store.get("zb-week", 1);
// Semanas del plan: 1–4 = primer mes (1A–4A), 5–8 = segundo mes (1B–4B)
const wkLabel = (w) => `${((w - 1) % 4) + 1}${w <= 4 ? "A" : "B"}`;
const DOW = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const DOW_SHORT = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const plain = (x) => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const todayDow = () => (new Date().getDay() + 6) % 7;      // 0 = lunes
let selDow = todayDow(), showAllDays = false;
// Qué día de la semana es cada sesión según su campo "Día" (Lunes, Miércoles…)
// Sesiones que hace cada atleta según sus días por semana (3–6). Sin elegir: las del programa sin las "extra".
const FREQ_DAYS = { 1: [2], 2: [1, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5] };
// 1 o 2 días por semana: las sesiones más importantes de cada programa (Musculación 1 día = cuerpo completo)
const FREQ_LOW = { 1: { 1: ["fuerza"], 2: ["agil"], 3: ["fuerza"], 4: ["full"], 5: ["explo"], 6: ["agil"], 7: ["agil"], 8: ["fuerza"] }, 2: { 1: ["fuerza", "explo"], 2: ["fuerza", "agil"], 3: ["fuerza", "explo"], 4: ["fuerza", "mu_torso"], 5: ["fuerza", "explo"], 6: ["explo", "agil"], 7: ["explo", "agil"], 8: ["fuerza", "explo"] } };
function lowFreq(prog, n, pid) {
  const base = prog.days.filter((d) => !d.extra);
  let keys = FREQ_LOW[n]?.[pid] || base.slice(0, n).map((d) => d.key);
  if (keys[0] === "full") {   // cuerpo completo: 2 ejercicios de cada sesión del programa (misma dosis en las tres)
    const b3 = base.slice(0, 3); if (b3.length < 3) keys = [base[0].key];
    else return [{ ...b3[0], swapKey: "full", title: "Cuerpo completo", note: "Un poco de todo el cuerpo en una sola sesión: pierna, empuje y tirón.", ex: Object.fromEntries(["A", "B", "C"].map((V) => [V, b3.flatMap((d) => (d.ex[V] || []).slice(0, 2))])) }];
  }
  const out = keys.map((k) => prog.days.find((d) => d.key === k)).filter(Boolean);
  return out.length === n ? out : base.slice(0, n);
}
// Pádel con 1 o 2 días: las sesiones rotan cada semana en orden Fuerza → Explosividad → Agilidad
const ROTA = { 1: ["fuerza", "explo", "agil"] };
function rotating(prog, a) {
  const n = a?.custom?.freq || autoFreq(prog, a), pid = +(a?.program_id || planProg) || 1;
  const order = (ROTA[pid] || []).filter((k) => prog.days.some((d) => d.key === k));
  return (n === 1 || n === 2) && order.length === 3 ? { n, order } : null;
}
// w: semana del plan (1–8). w = "all": todas las sesiones distintas que puede hacer (para el entrenador)
// Musculación + carrera dentro del mismo plan: de los días de entreno que marca el atleta,
// después de 2 días de entreno de físico, el siguiente es carrera, y el sábado también.
// Sesiones de carrera (programa 5 o 10 km) metidas en el plan de musculación, en sus días de carrera
function runDayList(who) {
  const ad = addonOf(who); if (!ad) return [];
  const r = runSplit(who); if (r.length) return r;
  return P && planProg === (+who.program_id || 1) ? [...new Set(Object.values(runDays(ad.n, who, P, planProg)))].sort((x, y) => x - y) : [];
}
function runSessions(who, w, level, phase) {
  const ad = addonOf(who), AP = ad && ADDON_P[ad.prog]; if (!AP?.days) return [];
  const days = runDayList(who).slice(0, 3);
  const keys = { 1: ["agil"], 2: ["explo", "agil"], 3: ["explo", "run_easy", "agil"] }[days.length] || [];
  const km = ad.prog === 7 ? "10 km" : "5 km", wp = who.week_plan || {};
  return days.map((day, i) => {
    const k = keys[i], b = AP.days.find((x) => x.key === k); if (!b || !AP.dose?.[k]) return null;
    return { ...b, key: "run_" + k, isRun: true, plio: true, when: DOW[day], fisDay: day, hora: String(wp.fis?.[day] || wp.run?.[day] || ""),
      title: `🏃 ${String(b.title || "").replace(/^Día \d+\s*·\s*/i, "")}`,
      doseOv: AP.dose[k][Math.min(level, AP.dose[k].length - 1)][phase], restOv: AP.rest?.[k]?.[phase] || "" };
  }).filter(Boolean);
}
function runRule(days) {
  const run = []; let fis = 0;
  for (const v of days) {
    if (v === 5 || fis >= 2) { run.push(v); fis = 0; } else fis++;
  }
  return run;
}
const daysOf = (o) => Object.keys(o || {}).map(Number).filter((i) => i >= 0 && i <= 6).sort((x, y) => x - y);
// Días de entreno: los que marcó; si no marcó, los de "cuántos días entrenas" (lunes a sábado, el domingo descansa)
function trainDays(a) {
  const m = daysOf(a?.week_plan?.fis); if (m.length) return m;
  const ad = addonOf(a), n = Math.min(6, +a?.want_days || ((+a?.custom?.freq || 3) + (ad ? ad.n : 0)));
  return FREQ_DAYS[n] ? FREQ_DAYS[n].slice() : [];
}
function runSplit(a) {
  if (!addonOf(a)) return [];
  const ex = daysOf(a?.week_plan?.run); if (ex.length) return ex;
  return runRule(trainDays(a));
}
function sessionsFor(prog, a, w) {
  const runs = w === "all" ? [] : runSplit(a);
  const TD = runs.length ? trainDays(a).filter((v) => !runs.includes(v)) : null;
  if (TD && TD.length) a = { ...a, custom: { ...(a.custom || {}), freq: TD.length } };
  let out = sessionsBase(prog, a, w);
  if (w === "all") return out;
  const fis = TD || daysOf(a?.week_plan?.fis);
  if (fis.length && fis.length >= out.length) out = out.map((d, i) => ({ ...d, when: DOW[fis[i]], fisDay: fis[i], hora: String(a.week_plan?.fis?.[fis[i]] || "") }));
  if ((+(a?.program_id || planProg) || 1) === 1 && a?.week_plan?.pad) out = matchAware(out, a.week_plan.pad, +w || 1, a.schedule || null);
  return out;
}
// Pádel: si hay partido intenso, recoloca las sesiones de la semana (en los mismos días que entrena)
// para que la explosividad y la fuerza no caigan el mismo día del partido ni el día antes.
function matchAware(list, pad, w, sched) {
  const hard = Object.keys(pad).filter((i) => pad[i]?.t === "intenso").map(Number);
  if (!hard.length || list.length < 1) return list;
  // los días reales de cada sesión (también si el entrenador los fijó a mano)
  const days = list.map((d) => dowOf(d, sched)); if (days.some((x) => x < 0)) return list;
  const load = (k) => (k === "explo" ? 3 : k === "fuerza" ? 2 : k === "agil" ? (w % 2 === 0 ? 3 : 1) : 1);
  const risk = (day) => (hard.includes(day) ? 2 : hard.includes((day + 1) % 7) ? 1.5 : 0);
  const n = list.length; let best = list.map((_, i) => i), bestC = Infinity;
  const perm = (arr, used) => {
    if (arr.length === n) { const c = arr.reduce((t, j, i) => t + load(list[j].key) * risk(days[i]), 0); if (c < bestC - 1e-9) { bestC = c; best = arr.slice(); } return; }
    for (let j = 0; j < n; j++) if (!used[j]) { used[j] = 1; arr.push(j); perm(arr, used); arr.pop(); used[j] = 0; }
  };
  perm([], []);
  const out = best.map((j, i) => {
    const slot = list[i], d = list[j], day = days[i];
    const when = hard.includes(day) ? "hoy" : "mañana";
    // Explosividad o pliometría que no se pueden apartar del partido intenso: se cambian por agilidad suave
    const sub = risk(day) > 0 && load(d.key) >= 3 ? when : "";
    const warn = !sub && risk(day) > 0 && load(d.key) >= 2 ? when : "";
    return { ...d, schedKey: slot.schedKey, when: DOW[day], fixDay: day, fisDay: slot.fisDay, hora: slot.hora, moved: j !== i && !sub, matchWarn: warn, matchSub: sub };
  });
  // Si la explosividad se cambió por agilidad por el partido intenso y esa semana toca pliometría en un día tranquilo,
  // ese día se hace la explosividad: así la semana tiene fuerza, agilidad y explosividad.
  if (w % 2 === 0) {
    const ex = out.find((d) => d.key === "explo" && d.matchSub), ag = out.find((d) => d.key === "agil" && !d.matchSub && !d.matchWarn);
    if (ex && ag) ag.toExplo = DOW[ex.fixDay];
  }
  return out;
}
function sessionsBase(prog, a, w) {
  if (!prog?.days) return [];
  const n = a?.custom?.freq || autoFreq(prog, a), rot = rotating(prog, a);
  const strip = (d) => String(d.title || "").replace(/^Día \d+\s*·\s*/i, "");
  if (rot) {
    if (w === "all") return rot.order.map((k) => prog.days.find((d) => d.key === k)).map((d) => ({ ...d, title: strip(d) }));
    const start = ((+w || 1) - 1) * n;
    return Array.from({ length: n }, (_, i) => { const d = prog.days.find((x) => x.key === rot.order[(start + i) % 3]);
      return { ...d, title: strip(d), schedKey: `slot${i + 1}`, when: DOW[FREQ_DAYS[n][i]] }; });
  }
  if (n === 1 || n === 2) return lowFreq(prog, n, +(a?.program_id || planProg) || 1).map((d, i) => ({ ...d, title: String(d.title || "").replace(/^Día \d+\s*·\s*/i, ""), when: DOW[FREQ_DAYS[n][i]] }));
  const list = n && prog.freq?.[n];
  if (list) return list.map((k) => prog.days.find((d) => d.key === k)).filter(Boolean).map((d, i) => ({ ...d, title: String(d.title || "").replace(/^Día \d+\s*·\s*/i, ""), when: DOW[FREQ_DAYS[n]?.[i] ?? i] }));
  return prog.days.filter((d) => !d.extra);
}
// Días que pidió el atleta en su ficha (si el entrenador no ha elegido otros). 2 días o menos: el programa base.
function autoFreq(prog, a) {
  const w = +a?.want_days, ks = Object.keys(prog?.freq || {}).map(Number).sort((x, y) => x - y);
  if (!w || !ks.length) return null;
  if (w < 3) return w;
  return ks.filter((k) => k <= w).pop() || null;
}
const dowDefault = (d) => { const w = plain(d.when); for (let i = 0; i < 7; i++) if (w.includes(plain(DOW[i]))) return i; return -1; };
const dowOf = (d, sched) => { if (Number.isInteger(d.fixDay)) return d.fixDay; const v = (sched === undefined ? me?.schedule : sched)?.[d.schedKey || d.key]; return Number.isInteger(v) && v >= 0 && v <= 6 ? v : dowDefault(d); };
const dowOfS = dowOf;
let myLoads = [], myTests = [];
let athletes = [], openId = null, detail = null;
let captchaToken = null, turnstileId = null;

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3500);
}

// ---------- Errores: se guardan y, si es nuevo, avisan al entrenador ----------
const KNOWN = /Inicia sesión|no está activo|Demasiadas|Revisa los datos|no válid|No puedes|no es tuyo|máximo|Solo el|no encontrado|No se puede|bloqueado|PIN|móvil|código/i;
function friendly(e) {
  const m = String(e?.message ?? e ?? "");
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Sin conexión. Revisa internet y vuelve a intentarlo.";
  if (/Invalid login credentials/i.test(m)) return "El móvil o el PIN no son correctos.";
  if (/already registered|already exists/i.test(m)) return "Ya hay una cuenta con ese móvil. Entra con tu PIN.";
  if (/captcha/i.test(m)) return "No se ha podido comprobar que no eres un robot. Vuelve a intentarlo.";
  if (/rate limit|too many/i.test(m)) return "Demasiados intentos. Espera unos minutos.";
  if (KNOWN.test(m)) return m.replace(/^ERROR:\s*/, "");
  return "Algo ha fallado. Inténtalo de nuevo.";
}
async function report(kind, err, ctx) {
  try {
    if (!sb || !me) return;
    const m = String(err?.message ?? err ?? "");
    if (KNOWN.test(m) || /Failed to fetch|NetworkError|Load failed/i.test(m)) return;
    const { data } = await sb.rpc("log_error", { p_kind: kind, p_message: m.slice(0, 300), p_detail: String(err?.stack ?? "").slice(0, 2000), p_context: ctx ?? { tab } });
    if (data) callFn("notify", { action: "error", error_id: data }).catch(() => {});
  } catch (_) { /* nada */ }
}
window.addEventListener("error", (e) => report("app", e.error || e.message));
window.addEventListener("unhandledrejection", (e) => report("app", e.reason));

async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args || {});
  if (error) { report("rpc", error, { fn }); throw new Error(friendly(error)); }
  return data;
}
async function q(promise) {
  const { data, error } = await promise;
  if (error) { report("consulta", error, { tab }); throw new Error(friendly(error)); }
  return data;
}
async function callFn(name, body, useUserToken = true) {
  let token = CONFIG.SUPABASE_KEY;
  if (useUserToken) { const { data } = await sb.auth.getSession(); token = data.session?.access_token || token; }
  const r = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: CONFIG.SUPABASE_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "No se ha podido completar.");
  return j;
}

// ---------- Protección anti-robots (Cloudflare Turnstile) ----------
function loadTurnstile() {
  if (!CONFIG.TURNSTILE_SITE_KEY || window.turnstile || $("#cf-script")) return;
  const s = document.createElement("script");
  s.id = "cf-script"; s.async = true;
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  s.onload = mountTurnstile;
  document.head.appendChild(s);
}
function mountTurnstile() {
  const box = $("#cf"); if (!box || !CONFIG.TURNSTILE_SITE_KEY || !window.turnstile) return;
  captchaToken = null;
  turnstileId = window.turnstile.render(box, {
    sitekey: CONFIG.TURNSTILE_SITE_KEY, language: "es", theme: "auto",
    callback: (t) => (captchaToken = t), "expired-callback": () => (captchaToken = null),
  });
}
function resetTurnstile() { captchaToken = null; try { if (window.turnstile && turnstileId != null) window.turnstile.reset(turnstileId); } catch (_) {} }
function needCaptcha() { return CONFIG.TURNSTILE_SITE_KEY && !captchaToken; }

// =====================================================================
//  ACCESO: entrar, crear cuenta, recuperar PIN
// =====================================================================
function setHeader(loggedIn) {
  $("#tabs").hidden = !loggedIn; $("#who").hidden = !loggedIn;
  if (!loggedIn) { $("#progress").innerHTML = ""; const sb0 = $("#sub"); if (sb0.dataset.orig) sb0.textContent = sb0.dataset.orig; sb0.hidden = false; }
}

function renderAuth(mode = "login", msg = "") {
  setHeader(false);
  const pinField = (id, label) => `<label class="field"><span class="label">${label}</span><input id="${id}" type="password" inputmode="numeric" autocomplete="${mode === "login" ? "current-password" : "new-password"}" maxlength="4" pattern="[0-9]*" placeholder="4 cifras"></label>`;
  const phoneField = `<label class="field"><span class="label">Móvil</span><input id="a-phone" type="tel" inputmode="tel" autocomplete="username" placeholder="600 000 000"></label>`;
  let body = "";
  if (mode === "login") {
    body = `<h3>Entrar</h3><p class="muted" style="margin:0;font-size:14px">Con tu móvil y tu PIN de 4 cifras.</p>
      ${phoneField}${pinField("a-pin", "PIN")}
      <div class="cf" id="cf"></div>
      <button class="btn" id="doLogin">Entrar</button>
      <div class="err" id="aErr">${esc(msg)}</div>
      <div class="row" style="justify-content:space-between"><button class="linkbtn" data-auth="signup">Crear cuenta</button><button class="linkbtn" data-auth="forgot">¿Has olvidado tu PIN?</button></div>`;
  } else if (mode === "signup") {
    body = `<h3>Crear cuenta</h3><p class="muted" style="margin:0;font-size:14px">Después, Zeben activará tu plan cuando confirme el pago.</p>
      <label class="field"><span class="label">Nombre y apellido</span><input id="a-name" autocomplete="name" maxlength="40"></label>
      <label class="field"><span class="label">¿Qué quieres entrenar?</span><select id="a-prog"><option value="">Elige tu actividad…</option>${Object.entries(PROGRAMS).map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join("")}</select></label>
      ${phoneField}${pinField("a-pin", "Elige un PIN")}${pinField("a-pin2", "Repite el PIN")}
      <label class="check"><input type="checkbox" id="a-consent"><span>He leído la <a href="privacidad.html" target="_blank" rel="noopener">política de privacidad</a> y acepto que ZEBEN guarde mis datos físicos (peso, altura, lesiones y resultados) para preparar y seguir mi plan.</span></label>
      <div class="cf" id="cf"></div>
      <button class="btn" id="doSignup">Crear cuenta</button>
      <div class="err" id="aErr">${esc(msg)}</div>
      <button class="linkbtn" data-auth="login">Ya tengo cuenta</button>`;
  } else {
    body = `<h3>Recuperar el PIN</h3><p class="muted" style="margin:0;font-size:14px">Usa el código de recuperación que guardaste al crear la cuenta. Si no lo tienes, pide a Zeben que te ponga un PIN nuevo.</p>
      ${phoneField}
      <label class="field"><span class="label">Código de recuperación</span><input id="a-code" autocomplete="off" autocapitalize="characters" maxlength="16" placeholder="XXXX-XXXX-XXXX"></label>
      ${pinField("a-pin", "PIN nuevo")}
      <button class="btn" id="doForgot">Cambiar PIN</button>
      <div class="err" id="aErr">${esc(msg)}</div>
      <button class="linkbtn" data-auth="login">Volver a entrar</button>`;
  }
  $("#app").innerHTML = `<div class="auth"><div class="panel">${body}</div></div>`;
  turnstileId = null;
  if (mode !== "forgot") { if (window.turnstile) mountTurnstile(); else loadTurnstile(); }
}

function readAuth() {
  const phone = normPhone($("#a-phone")?.value);
  const pin = ($("#a-pin")?.value || "").trim();
  return { phone, pin };
}
async function doLogin(btn) {
  const { phone, pin } = readAuth(); const err = $("#aErr");
  if (!phone) return (err.textContent = "Escribe un móvil español de 9 cifras.");
  if (!/^\d{4}$/.test(pin)) return (err.textContent = "El PIN tiene 4 cifras.");
  if (needCaptcha()) return (err.textContent = "Espera a que termine la comprobación anti-robots.");
  btn.disabled = true; err.textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: emailOf(phone), password: passwordOf(phone, pin), options: { captchaToken: captchaToken || undefined } });
  btn.disabled = false; resetTurnstile();
  if (error) { err.textContent = friendly(error); return; }
  await start();
}
async function doSignup(btn) {
  const { phone, pin } = readAuth(); const err = $("#aErr");
  const name = ($("#a-name").value || "").replace(/[<>]/g, "").trim();
  if (name.length < 2) return (err.textContent = "Escribe tu nombre.");
  const prog = $("#a-prog").value; if (!prog) return (err.textContent = "Elige qué quieres entrenar.");
  if (!phone) return (err.textContent = "Escribe un móvil español de 9 cifras.");
  if (!/^\d{4}$/.test(pin)) return (err.textContent = "El PIN tiene que ser de 4 cifras.");
  if (/^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|4321)$/.test(pin)) return (err.textContent = "Ese PIN es muy fácil de adivinar. Elige otro.");
  if (pin !== $("#a-pin2").value.trim()) return (err.textContent = "Los dos PIN no coinciden.");
  if (!$("#a-consent").checked) return (err.textContent = "Para crear la cuenta tienes que aceptar la política de privacidad.");
  if (needCaptcha()) return (err.textContent = "Espera a que termine la comprobación anti-robots.");
  btn.disabled = true; err.textContent = "";
  const { data, error } = await sb.auth.signUp({ email: emailOf(phone), password: passwordOf(phone, pin), options: { data: { name, consent: "true", program: prog }, captchaToken: captchaToken || undefined } });
  btn.disabled = false; resetTurnstile();
  if (error) { err.textContent = friendly(error); return; }
  if (!data.session) { err.textContent = "Cuenta creada. Ahora entra con tu móvil y tu PIN."; return; }
  callFn("notify", { action: "signup" }).catch(() => {});
  await start({ newUser: true });
}
async function doForgot(btn) {
  const { phone, pin } = readAuth(); const err = $("#aErr");
  const code = ($("#a-code").value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!phone) return (err.textContent = "Escribe un móvil español de 9 cifras.");
  if (code.length !== 12) return (err.textContent = "El código de recuperación tiene 12 caracteres.");
  if (!/^\d{4}$/.test(pin)) return (err.textContent = "El PIN nuevo tiene que ser de 4 cifras.");
  btn.disabled = true; err.textContent = "";
  try { await callFn("recover", { action: "reset", phone, code, pin }, false); renderAuth("login", ""); toast("PIN cambiado. Ya puedes entrar."); }
  catch (e) { err.textContent = /fetch|Load failed|NetworkError|completar/i.test(e.message) ? "Ahora mismo no se puede recuperar el PIN desde aquí. Pide a Zeben que te ayude." : e.message; }
  finally { btn.disabled = false; }
}

// Código de recuperación: 12 caracteres sin letras que se confundan
function newRecoveryCode() {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; const b = new Uint32Array(12); crypto.getRandomValues(b);
  return Array.from(b, (x) => A[x % A.length]).join("");
}
async function showRecovery(first) {
  const code = newRecoveryCode();
  try { await rpc("set_recovery_code", { p_code: code }); } catch (e) { toast(e.message); return; }
  const pretty = code.replace(/(.{4})(?=.)/g, "$1-");
  $("#app").innerHTML = `<div class="auth"><div class="panel">
    <h3>${first ? "Guarda tu código de recuperación" : "Tu código nuevo"}</h3>
    <p class="muted" style="margin:4px 0 0;font-size:14px">Si olvidas el PIN, con este código puedes poner uno nuevo. Solo se muestra ahora. Guárdalo en tus notas o hazle una captura.</p>
    <div class="code" id="rcode">${esc(pretty)}</div>
    <button class="btn ghost" id="copyCode" style="width:100%">Copiar código</button>
    <button class="btn" id="codeDone" style="width:100%;margin-top:10px">Ya lo he guardado</button>
  </div></div>`;
  $("#copyCode").onclick = () => navigator.clipboard?.writeText(pretty).then(() => toast("Copiado"), () => toast("Mantén pulsado el código para copiarlo"));
  $("#codeDone").onclick = () => { go(tab); };
}

// =====================================================================
//  ARRANQUE
// =====================================================================
async function loadMe() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  return await q(sb.from("profiles").select("*").eq("id", user.id).maybeSingle());
}
const isActive = (p) => p && (p.is_admin || (p.active && (!p.paid_until || p.paid_until >= todayISO())));

async function start(opts = {}) {
  try {
    me = await loadMe();
    if (!me) { renderAuth("login"); return; }
    P = null;
    if (isActive(me)) {
      planProg = myProg();
      P = await loadProgram(planProg);
      staleDone = new Set(); const s = await doneRowsFor(me.id, me);
      done = {}; s.forEach((r) => (done[`${r.week}-${r.day}`] = true));
      week = autoWeek();
    }
    setHeader(true); setWatermark();
    setModality();
    setWhoAvatar();
    const hash = location.hash.replace("#", "");
    if (opts.newUser) { await showRecovery(true); return; }
    go(hash || (me.is_admin ? "atletas" : "plan"));
  } catch (e) {
    $("#app").innerHTML = `<div class="empty" style="margin-top:24px"><b>No se ha podido cargar.</b><br>${esc(friendly(e))}<br><br><button class="btn" id="retry">Reintentar</button></div>`;
    $("#retry").onclick = () => start();
  }
}

const hasComp = () => !!(P && ((P.competition?.sessions || []).length || (P.matchday?.blocks || []).length));
// Ejercicios a un lado: indica que la dosis es por pierna / brazo / lado
function sideOf(name, dose) {
  const n = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\bcada |\bpor (lado|pierna|brazo|mano)|\btotal/.test(String(dose || "").toLowerCase() + " " + n)) return "";
  if (/carry a una mano|suitcase|maleta/.test(n)) return "cada mano";
  if (/una mano|un brazo|unilateral|rotacion externa|punetazo/.test(n)) return "cada brazo";
  if (/una pierna|un pie|bulgara|zancada|split (squat|jump)|step-?up|pistol|unipodal/.test(n)) return "cada pierna";
  if (/plancha lateral|copenhague|pallof|lanzamiento (lateral|rotacional)|lenador|woodchop|rotacion explosiva|remate en sombra/.test(n)) return "cada lado";
  return "";
}
const sideTag = (name, dose, ms) => { const t = ms?.s === "no" ? "" : ms?.s ? "cada " + ms.s : sideOf(name, dose); return t ? ` <small class="side">${t}</small>` : ""; };
// Explicación para los ejercicios que vienen sin ella (calentamientos, día de partido…)
const CUE_FB = [
  [/calentamiento dinamico de padel|calentamiento de padel/, "Trote suave por la pista, desplazamientos laterales y hacia atrás, skipping, giros de tronco y golpes en sombra sin bola: drive, revés, volea y remate."],
  [/calentamiento dinamico|movilidad articular|movilidad dinamica/, "Círculos de tobillos, rodillas, cadera, tronco y hombros, y balanceos de piernas. Suave y sin rebotes."],
  [/puente de gluteo/, "Tumbado boca arriba, talones cerca del cuerpo. Sube la cadera apretando el glúteo, 1 s arriba y baja despacio."],
  [/rotacion(es)? (externa )?de hombro con banda/, "Codo pegado al cuerpo a 90°. Gira el antebrazo hacia fuera contra la banda y vuelve lento."],
  [/rotacion(es)? de hombro/, "Círculos amplios con los brazos hacia delante y hacia atrás, sin forzar."],
  [/trote suave|carrera suave/, "Ritmo muy cómodo, que puedas hablar."],
  [/skipping/, "Rodillas arriba, pasos cortos y rápidos, brazos acompañando."],
  [/talones al gluteo/, "Talón hacia el glúteo, pasos cortos y rápidos."],
  [/desplazamiento(s)? lateral/, "Pasos laterales rápidos sin cruzar los pies, bajo y con el peso en la punta."],
  [/golpes en sombra|sombra/, "Gesto completo del golpe sin bola: prepara, golpea y vuelve a la posición de espera."],
  [/split.?step/, "Saltito pequeño justo cuando el rival golpea y sal rápido hacia la bola."],
  [/jumping jacks/, "Abre y cierra piernas y brazos a la vez, ritmo constante."],
  [/sprint/, "Arranca fuerte, corre relajado y vuelve andando."],
  [/estiramiento/, "Aguanta cada estiramiento sin rebotes, respirando tranquilo."],
];
const cueFor = (name, cue) => cue || (CUE_FB.find(([re]) => re.test(plain(name))) || [])[1] || FAM_NAMES.get(plain(name))?.c || "";
// Ejercicios retirados de todos los planes (p. ej. su vídeo solo mostraba anuncios)
const HIDE_EX = (n) => /calentamiento dinamico de padel/.test(plain(n));
const exRow = (w) => { if (HIDE_EX(w[0])) return ""; const c = cueFor(w[0], w[3]); return `<div class="ex"><span class="n">${esc(w[0])}</span><span class="rx" style="font-size:16px">${esc(w[1])}${sideTag(w[0], w[1])}</span>${c ? `<span class="cue">${esc(c)}</span>` : ""}${vid(w[2], w[0])}</div>`; };
function renderTabs() {
  const t = [["plan", "Mi plan"], ["progreso", "Progreso"], ["perfil", "Perfil"]];
  if (me.is_admin) t.unshift(["atletas", "Atletas"]), t.splice(2, 0, ["editor", "Editar plan"]), t.push(["errores", "Errores"]);
  if (hasComp() || tab === "competicion") t.splice(t.findIndex(([k]) => k === "plan") + 1, 0, ["competicion", "Competición"]);
  $("#tabs").innerHTML = t.map(([k, l]) => `<button role="tab" aria-selected="${k === tab}" data-tab="${k}">${l}</button>`).join("");
}
function go(t) {
  const allowed = ["plan", "competicion", "progreso", "perfil"].concat(me.is_admin ? ["atletas", "editor", "errores"] : []);
  if (tab === "editor" && t !== "editor" && edDirty && !confirm("Tienes cambios del plan sin guardar. ¿Salir sin guardar?")) { renderTabs(); return; }
  if (t !== "editor") { ED = null; edDirty = false; }
  tab = allowed.includes(t) ? t : "plan";
  if (location.hash !== "#" + tab) history.replaceState(null, "", "#" + tab);
  renderTabs(); renderProgress();
  if (!me.consent_at) return renderConsent();
  ({ plan: renderPlan, competicion: renderCompetition, progreso: renderMyProgress, perfil: renderProfile, atletas: renderAthletes, editor: renderEditor, errores: renderErrors }[tab])();
  window.scrollTo(0, 0);
}
function renderProgress() {
  if (!P) { $("#progress").innerHTML = ""; return; }
  const [n, total] = doneCount(P, me, done);
  $("#progress").innerHTML = `<div class="bar"><span style="width:${Math.round(n / total * 100)}%"></span></div><div class="ptxt">${n} de ${total} sesiones completadas</div>`;
}

function renderConsent() {
  $("#app").innerHTML = `<div class="auth"><div class="panel"><h3>Antes de seguir</h3>
    <p style="font-size:14px">Para preparar tu plan, ZEBEN guarda tus datos físicos (peso, altura, lesiones y resultados). Puedes leer cómo se tratan en la <a href="privacidad.html" target="_blank" rel="noopener">política de privacidad</a>.</p>
    <button class="btn" id="giveConsent" style="width:100%">Acepto</button>
    <button class="btn ghost" id="logout2" style="width:100%;margin-top:10px">No acepto, salir</button></div></div>`;
  $("#giveConsent").onclick = async () => { try { await rpc("give_consent"); me.consent_at = new Date().toISOString(); go(tab); } catch (e) { toast(e.message); } };
  $("#logout2").onclick = logout;
}

// =====================================================================
//  MI PLAN
// =====================================================================
function lockedCard() {
  const expired = me.active && me.paid_until && me.paid_until < todayISO();
  return `<div class="panel lock"><div class="big">🔒</div>
    <h3 style="margin-top:10px">${expired ? "Tu plan ha caducado" : "Tu plan está pendiente de activar"}</h3>
    <p class="muted" style="font-size:14px">${expired ? `Venció el ${fmtDate(me.paid_until)}. Habla con Zeben para renovarlo.` : "Zeben lo activará en cuanto confirme el pago. Te llegará un aviso si los tienes activados en Perfil."}</p>
    <p style="font-size:14px">Mientras tanto, completa tus datos en <button class="linkbtn" data-tab="perfil">Perfil</button>.</p></div>`;
}

// =====================================================================
//  PLAN PERSONALIZADO: se adapta solo al objetivo y a las zonas de lesión,
//  y el entrenador puede cambiar o quitar ejercicios para cada atleta
// =====================================================================
const ZONES = { rodilla: "Rodilla", tobillo: "Tobillo", hombro: "Hombro", lumbar: "Zona lumbar", cadera: "Cadera", aductor: "Aductores", isquio: "Isquiotibiales", muneca: "Codo o muñeca", cuello: "Cuello" };
const X = (n, c, v) => ({ n, c, v });
// Para cada zona: [palabras del ejercicio, alternativa]. Gana la primera que encaje.
const INJ_RULES = {
  rodilla: [
    [/salto|jump|pliometr|burpee|comba|skipping|sprint|drop|bound|rebote/, [X("Elevación de talones lenta", "En lugar del ejercicio de impacto: sin saltos mientras te moleste la rodilla.", "elevación de talones técnica"), X("Gemelo sentado", "Sin impacto, recorrido completo y lento.", "gemelo sentado técnica"), X("Isometría de gemelo en escalón", "Aguanta 20–30 s de puntillas sin dolor.", "isometría gemelo")]],
    [/extension de cuadriceps|extension de cuádriceps/, X("Isometría de cuádriceps en pared", "Espalda en la pared, rodillas a 45–60°. Aguanta 30–45 s sin dolor.", "sentadilla isométrica pared")],
    [/sentadilla|squat|zancada|lunge|bulgara|step-up|step up|prensa|wall ball|thruster|hack|pistol|split/, [X("Hip thrust o puente de glúteo", "Pierna fuerte sin cargar la rodilla. Si no duele, más adelante volverás a la sentadilla.", "hip thrust técnica"), X("Abducción de cadera con banda", "Glúteo medio: estabiliza la rodilla. Sentada o tumbada de lado.", "abducción de cadera con banda"), X("Puente de glúteo a una pierna", "Cadera nivelada arriba, sin dolor en la rodilla.", "puente de glúteo a una pierna"), X("Curl femoral con fitball", "Isquios fuertes protegen la rodilla.", "curl femoral fitball")]],
    [/carrera|sled push|cambio de direccion|agilidad|t test|estrella|conos|desplazamiento|reaccion|shuffle|lateral/, [X("Bici estática o elíptica", "Mismo tiempo y esfuerzo, sin impacto en la rodilla.", "bicicleta estática intervalos"), X("Remo ergómetro", "Mismo tiempo y esfuerzo; para si molesta la rodilla.", "remo ergómetro técnica"), X("Ergómetro de brazos o bici suave", "Mantén el pulso alto sin cargar la rodilla.", "ergómetro de brazos")]],
  ],
  tobillo: [
    [/salto|jump|pliometr|burpee|comba|skipping|sprint|drop|bound|rebote|carrera|cambio de direccion|agilidad|t test|estrella|conos|desplazamiento|reaccion|shuffle|lateral|sled push/, [X("Bici estática o remo ergómetro", "Mismo tiempo y esfuerzo, sin impacto en el tobillo.", "bicicleta estática intervalos"), X("Remo ergómetro", "Sin impacto en el tobillo.", "remo ergómetro técnica"), X("Ergómetro de brazos o bici suave", "Mantén el pulso alto sin cargar el tobillo.", "ergómetro de brazos")]],
    [/talones|gemelo|calf/, X("Gemelo sentado con poco peso", "Recorrido sin dolor, sin rebotes.", "gemelo sentado técnica")],
  ],
  hombro: [
    [/press militar|press de hombro|push press|arnold|elevacion lateral|elevaciones laterales|wall ball|thruster|overhead|sobre la cabeza|fondos|dominada|pullover|skierg/, [X("Rotación externa de hombro con banda", "Codo pegado al cuerpo, sin dolor. Fortalece el hombro mientras se recupera.", "rotación externa hombro banda"), X("Elevación en Y tumbada boca abajo", "Brazos en Y, sin peso o muy ligero, sin dolor.", "y raise boca abajo"), X("Retracción escapular con banda", "Junta las escápulas sin subir los hombros.", "retracción escapular banda")]],
    [/press banca|flexion|press de pecho|press inclinado|aperturas|cruce de poleas|pec deck|floor press|press plano/, [X("Press en el suelo con agarre neutro", "Mancuernas ligeras y palmas enfrentadas. Para si duele.", "floor press agarre neutro"),
      X("Press de pecho en máquina con agarre neutro", "Peso ligero y recorrido corto, sin dolor.", "press pecho máquina agarre neutro"),
      X("Press con mancuerna a una mano en el suelo", "Una mano cada vez, codo a 45°. Para si duele.", "floor press una mano mancuerna"),
      X("Flexiones con manos elevadas en banco", "Inclinado para cargar menos el hombro. Para si duele.", "flexiones inclinadas banco")]],
    [/jalon|remo invertido|burpee|toques de hombro/, X("Face pull con banda", "Codos altos, peso ligero y sin dolor.", "face pull con banda elástica")],
  ],
  lumbar: [
    [/peso muerto|buenos dias|good morning/, X("Hip thrust", "Glúteo y cadena posterior sin cargar la zona lumbar.", "hip thrust técnica")],
    [/remo con barra|remo inclinado/, X("Remo con pecho apoyado", "Pecho en un banco inclinado: la espalda baja descansa.", "remo pecho apoyado banco")],
    [/sentadilla trasera|sentadilla frontal|thruster|sandbag|saco/, X("Sentadilla goblet ligera", "Peso delante del pecho, tronco erguido y recorrido sin dolor.", "sentadilla goblet técnica")],
    [/superman|russian twist|rueda abdominal|rotacion|giro|swing|sled pull|lanzamiento/, [X("Dead bug", "Zona lumbar pegada al suelo todo el tiempo.", "dead bug ejercicio técnica"), X("Bird dog", "Brazo y pierna contrarios sin mover la cadera.", "bird dog ejercicio técnica"), X("Plancha lateral de rodillas", "Cadera alta, sin dolor lumbar.", "plancha lateral de rodillas")]],
  ],
  cadera: [
    [/salto|jump|pliometr|burpee|bound|rebote/, X("Puente de glúteo con banda", "Sin impacto. Empuja las rodillas hacia fuera contra la banda.", "puente de glúteo con banda")],
    [/sentadilla profunda|zancada|lunge|bulgara|split|step-up|step up|90\/90|aductor|lateral|pistol/, [X("Puente de glúteo a una pierna", "Recorrido corto y sin dolor en la cadera.", "puente de glúteo a una pierna"), X("Abducción de cadera con banda", "Rango cómodo y sin dolor.", "abducción de cadera con banda"), X("Bird dog", "Estabilidad de cadera sin carga.", "bird dog ejercicio técnica")]],
  ],
  aductor: [
    [/copenhague|copenhagen|aductor|sumo|zancada lateral|lateral lunge|cosaco|cossack|90\/90|apertura de piernas/, X("Isometría de aductores con balón", "Tumbado boca arriba, rodillas dobladas y un balón entre ellas. Aprieta 5 s al 50 % y suelta. Sin dolor.", "aductor squeeze isométrico balón")],
    [/salto lateral|desplazamiento|shuffle|cambio de direccion|agilidad|t test|estrella|conos|reaccion|sprint|split|skater|patinador/, X("Bici estática", "Mismo tiempo y esfuerzo, sin aperturas ni cambios de dirección mientras te molesta el aductor.", "bicicleta estática intervalos")],
  ],
  isquio: [
    [/nordic|nordico|curl femoral|curl de isquio|isquio|peso muerto|buenos dias|good morning|swing|bisagra|hip hinge/, X("Puente de glúteo isométrico", "Talones cerca del cuerpo, aguanta arriba 20–30 s. Sin dolor en la parte de atrás del muslo.", "puente de glúteo isométrico")],
    [/sprint|carrera|salto vertical|squat jump|broad jump|split jump|saltos en zancada|salto de longitud|bound|aceleraci|drop/, X("Bici estática o elíptica", "Mismo esfuerzo sin sprints ni saltos explosivos mientras te molesta el isquio.", "bicicleta estática intervalos")],
  ],
  muneca: [
    [/flexion|fondos|plancha|toques de hombro|burpee|rueda abdominal|mountain|escaladores/, X("Plancha sobre antebrazos", "Apoyo en antebrazos: la muñeca no carga peso.", "plancha abdominal técnica")],
    [/curl|press|dominada|jalon|farmer|remo|wall ball|thruster|skierg/, null],
  ],
  cuello: [
    [/encogimiento|press militar|overhead|sobre la cabeza|push press|pullover|superman/, X("Face pull con banda", "Peso ligero, cuello relajado y mirada al frente.", "face pull con banda elástica")],
  ],
};
const GOAL_RULES = {
  "Ganar músculo": { sets: 1, txt: "1 serie más en cada ejercicio para ganar músculo." },
  "Perder grasa": { sets: 0, fin: true, txt: "Final quemagrasa de 8–10 minutos en cada sesión." },
  "Salud y bienestar": { sets: -1, cap: true, txt: "1 serie menos e intensidad moderada (RPE 7 como máximo)." },
  "Volver tras una lesión": { sets: -1, cap: true, txt: "1 serie menos e intensidad moderada mientras vuelves." },
  "Preparar una competición": { sets: 0, txt: "La semana de tu prueba, sigue la pestaña Competición." },
};
// Ajustes del atleta a partir de su ficha. custom: { auto, sets, swaps: { "clave|A|0": {n,c,v} | {skip:true} } }
function personalFor(a, prog) {
  const cu = a?.custom || {}, auto = cu.auto !== false, out = { notes: [], sets: 0, cap: false, fin: false, swaps: cu.swaps || {}, auto };
  if (!a) return out;
  const g = auto ? GOAL_RULES[a.goal] : null;
  if (g) { out.sets = g.sets; out.cap = !!g.cap; out.fin = !!g.fin; out.notes.push(`Objetivo «${a.goal}»: ${g.txt}`); }
  if (Number.isInteger(cu.sets)) { out.sets = cu.sets; out.notes = out.notes.filter((x) => !/serie/.test(x)); if (cu.sets) out.notes.push(`Tu entrenador ha ajustado las series: ${cu.sets > 0 ? "+" : ""}${cu.sets} por ejercicio.`); }
  out.zones = auto && a.has_injury ? (a.injury_zones || []).filter((z) => INJ_RULES[z]) : [];
  if (out.zones.length) out.notes.push(`Lesión (${out.zones.map((z) => ZONES[z].toLowerCase()).join(", ")}): los ejercicios que cargan esa zona están cambiados por alternativas seguras.`);
  const hm = a.week_plan?.home; out.home = hm && hm.on && ![6, 7].includes(+prog) ? (Array.isArray(hm.eq) ? hm.eq : []) : null;
  if (out.home) out.notes.push(`Entreno en casa · ${out.home.length ? "material: " + out.home.map((k) => EQ[k]?.toLowerCase()).filter(Boolean).join(", ") : "sin material"}. Los ejercicios que necesitan otra cosa están cambiados por otros del mismo movimiento.`);
  out.prog = prog;
  return out;
}
// Ejercicio de una sesión tras aplicar lesión y retoques del entrenador. Devuelve null si se quita.
// Sin golpear el suelo ni la pared: los slams y lanzamientos de balón medicinal se cambian por gestos parecidos
// (misma potencia de cadera y tronco que el golpe de pádel). Las estaciones de HYROX y los WOD no se tocan.
const NOIMP = [
  [/slam lateral/, "Leñador de arriba abajo con banda", "De arriba, por encima del hombro, a la cadera contraria. Rápido y alterna lados.", "leñador de arriba abajo con banda elástica"],
  [/slam/, "Leñador de arriba abajo en polea", "Explosivo, de arriba a la cadera contraria girando la cadera. Como el slam, sin soltar nada.", "leñador polea alta a baja explosivo"],
  [/reves/, "Rotación explosiva con landmine (revés)", "Gesto de revés: primero la cadera y después los brazos.", "landmine rotation explosiva"],
  [/lanzamiento lateral|lanzamiento rotacional lateral/, "Rotación explosiva con landmine", "Gira la cadera como en el drive o el revés: rápido y controlando la vuelta.", "landmine rotation explosiva"],
  [/por encima de la cabeza|remate/, "Empuje landmine explosivo a un brazo", "Empuja desde la pierna y la cadera, como en el remate.", "landmine push press un brazo"],
  [/scoop|rotacional frontal|de abajo arriba/, "Leñador de abajo arriba en polea", "De la cadera a por encima del hombro contrario, con giro y rápido.", "leñador polea baja a alta explosivo"],
  [/pecho/, "Puñetazo con landmine", "Empuje rápido a un brazo girando la cadera.", "landmine punch"],
  [/lanzamiento|balon medicinal/, "Rotación explosiva con landmine", "Gira la cadera como en el drive o el revés: rápido y controlando la vuelta.", "landmine rotation explosiva"],
];
function noImpact(e, prog) {
  const n = plain(e[0]);
  if (/^(wod|amrap|emom|for time)|[+,]/.test(n)) return null;
  if (/wall ball/.test(n)) return prog === 2 ? null : ["Thruster con mancuernas", "Sentadilla y empuje arriba en un solo gesto.", e[2], "thruster mancuernas técnica"];
  if (!/slam|lanzamiento|balon medicinal|scoop/.test(n)) return null;
  if ([3, 5].includes(prog)) {   // en casa: con banda elástica
    const h = /slam/.test(n) ? ["Leñador de arriba abajo con banda", "De arriba, por encima del hombro, a la cadera contraria. Rápido.", "leñador de arriba abajo con banda elástica"]
      : /por encima de la cabeza|remate/.test(n) ? ["Remate en sombra con banda elástica", "El gesto del remate con la banda, rápido.", "remate con banda elástica"]
      : /scoop|rotacional frontal|de abajo arriba/.test(n) ? ["Leñador de abajo arriba con banda", "De la cadera a por encima del hombro contrario, con giro.", "leñador de abajo arriba con banda elástica"]
      : /pecho/.test(n) ? ["Press de pecho explosivo con banda", "Banda a la espalda, empuja rápido al frente.", "press de pecho con banda elástica explosivo"]
      : ["Rotación explosiva con banda", "Banda a la altura del pecho: gira la cadera rápido, como en el drive.", "rotación con banda elástica explosiva"];
    return [h[0], h[1], e[2], h[2]];
  }
  const m = NOIMP.find(([re]) => re.test(n));
  return m ? [m[1], m[2], e[2], m[3]] : null;
}
function personalEx0(pz, dayKey, v, i, e, used) {
  const sw = pz.swaps[`${dayKey}|${v}|${i}`];
  if (sw?.skip) return null;
  if (sw?.n) return { e: [sw.n, sw.c || "", e[2], sw.v || sw.n], tag: "Cambiado por tu entrenador" };
  const ni = noImpact(e, pz.prog); if (ni) e = ni;
  const name = plain(e[0]);
  for (const z of pz.zones || []) for (const [re, alt] of INJ_RULES[z]) {
    if (!re.test(name)) continue;
    if (alt === null) return { e: [e[0] + " (agarre neutro o con banda)", "Muñeca recta, peso ligero. Si molesta, sáltalo y coméntalo. " + e[1], e[2], e[3]], tag: `Adaptado por tu ${ZONES[z].toLowerCase()}` };
    const opts = Array.isArray(alt) ? alt : [alt];
    const pick = opts.find((o) => !used || !used.has(o.n)) || opts[0]; if (used) used.add(pick.n);
    return { e: [pick.n, pick.c, e[2], pick.v], tag: `Adaptado por tu ${ZONES[z].toLowerCase()} · antes: ${e[0]}` };
  }
  return { e, tag: "" };
}
function personalEx(pz, dayKey, v, i, e, used) {
  const r = personalEx0(pz, dayKey, v, i, e, used);
  if (!r || !pz.home || r.tag === "Cambiado por tu entrenador") return r;
  const h = homeAdapt(r.e, pz.home, i + String(dayKey).length, used, pz.prog);
  if (!h) { if (used) used.add(plain(r.e[0])); return r; }
  return { e: h, tag: (r.tag ? r.tag.replace(/ · antes: .*/, "") + " · " : "") + `Adaptado a tu material · antes: ${r.tag.includes("antes:") ? r.tag.split("antes: ")[1] : e[0]}` };
}
// =====================================================================
//  ENTRENO EN CASA: el atleta marca su material (week_plan.home = { on, eq: [...] }) y los ejercicios
//  que necesitan otra cosa se cambian por otros del mismo movimiento que sí puede hacer.
// =====================================================================
const EQ = { m: "Mancuernas", k: "Kettlebell (pesa rusa)", b: "Gomas elásticas", d: "Barra de dominadas", t: "TRX o anillas", x: "Barra y discos", c: "Comba", e: "Bici estática, cinta o elíptica" };
const EQ_RULES = [
  [/polea|maquina|prensa|meadows|remo sentado|remo en t\b|con peso\b|(?<!dominadas? o )jalon|smith|multipower|hack|trineo|sled|skierg|ergometro|assault|bici de aire|landmine|trap bar|pec deck|contractor|curl femoral|extension de cuadriceps|rueda abdominal|ghd|hiperextension|cajon|yoke|neumatico|saco|piedra|atlas|log |tronco|face pull(?!.*banda)|pallof(?!.*banda)|lenador(?!.*banda)|jalon explosivo|balon medicinal|wall ball/, "G"],
  [/con barra\b|barra ligera|press banca|sentadilla (trasera|frontal)(?!.*(mancuerna|kettlebell))|peso muerto(?!.*(mancuerna|kettlebell|una pierna|isometric|banda|mochila))|remo (con barra|pendlay|inclinado con barra)|push press(?!.*mancuerna)|thruster(?!.*mancuerna)|cargada(?!.*mancuerna)|good morning|buenos dias(?!.*(banda|peso corporal))|hip thrust(?!.*(mancuerna|una pierna|banda|isometric|peso corporal|sofa|mochila))|press militar(?!.*(mancuerna|banda))|arrancada|discos?\b/, "x"],
  [/safety bar|belt squat|tobillera|remo alto con cuerda|curl predicador|remo seal|banco inclinado/, "G"],
  [/press arnold|press de hombro(?!.*(banda|mochila|kettlebell))|curl (martillo|concentrado|arana|21|zottman)|pajaros(?!.*banda)/, "m"], [/carry(?!.*mochila)/, "m|k"],
  [/mancuerna/, "m"], [/kettlebell|pesa rusa/, "k"], [/banda|goma elastica/, "b"], [/dominada|colgad|barra fija|remo invertido(?!.*mesa)/, "d"],
  [/trx|anillas/, "t"], [/comba|saltar a la cuerda/, "c"], [/bici|eliptica|cinta de correr/, "e"], [/farmer/, "m|k"], [/^kettlebell swing|swing/, "m|k"],
];
const eqNeeds = (name) => { const n = plain(name); return EQ_RULES.filter(([re]) => re.test(n)).map(([, t]) => t); };
const eqOk = (name, eq, cue = "") => eqNeeds(name + " · " + cue).every((t) => t !== "G" && t.split("|").some((x) => eq.includes(x)));
// Movimiento → familia de casa con la que buscar alternativas
const EQ_PROBE = [[/gemelo|talones/, "gemelo"], [/sentadilla|prensa|hack|thruster|wall ball/, "sentadilla goblet"], [/peso muerto|buenos dias|good morning|rumano|swing|cargada|arrancada/, "peso muerto"],
  [/hip thrust|puente/, "hip thrust"], [/zancada|bulgara|step-up|split|sentadilla dividida/, "zancada atras"], [/gemelo|talones/, "gemelo"],
  [/press banca|press de pecho|aperturas|fondos|flexion|pec/, "flexiones"], [/press militar|press de hombro|push press|elevacion(es)? lateral|arnold/, "press de hombro"],
  [/jalon|dominada|pullover/, "jalon"], [/remo(?! ergometro)|face pull/, "remo con banda"], [/curl(?! femoral| nordico)|biceps/, "curl de biceps"],
  [/bici|eliptica|cinta|ergometro|skierg|assault|bici de aire|comba/, "bici estatica"]];
const HX2 = (n, c, ...rest) => ({ n, c });
const EQ_FB = [
  [/gemelo|talones/, [HX2("Elevación de gemelos a una pierna en un escalón", "Sube alto y baja lento."), HX2("Elevación de gemelos con mochila", "Mochila cargada a la espalda, sube alto.")]],
  [/pallof|lenador|rotacion|antirrotacion|polea|landmine|rueda abdominal|jalon explosivo|lanzamiento|slam/, [HX2("Press Pallof con banda", "Brazos estirados, que la banda no te gire."), HX2("Leñador con banda", "De arriba a la cadera contraria, gira el tronco."), HX2("Plancha con toque de hombros", "Sin mover la cadera."), HX2("Dead bug", "Zona lumbar pegada al suelo.")]],
  [/swing|cargada|arrancada|snatch|clean/, [HX2("Kettlebell swing", "Cadera explosiva, brazos relajados."), HX2("Swing con mancuerna", "Mancuerna con las dos manos, empuja con la cadera."), HX2("Salto desde sentadilla", "Salta alto y aterriza suave.")]],
  [/farmer|carry|trineo|sled|yoke|saco|arrastre|empuje/, [HX2("Farmer's carry con mancuernas", "Pasos cortos, hombros atrás."), HX2("Farmer's carry con kettlebell", "Agarre fuerte, tronco recto."), HX2("Carry con mochila cargada", "Mochila con libros o botellas, camina erguido."), HX2("Empuje isométrico contra la pared", "Cuerpo inclinado, empuja la pared con todo 10–15 s.")]],
  [/cajon|salto|jump/, [HX2("Salto vertical", "Salta alto y aterriza suave y en silencio."), HX2("Salto desde sentadilla", "Baja, salta y amortigua."), HX2("Step-up a una silla estable", "Sube con todo el pie apoyado y baja despacio.")]],
  [/triceps|press frances|fondos/, [HX2("Extensión de tríceps con mancuerna", "Codos quietos, estira del todo."), HX2("Extensión de tríceps con banda", "Codos pegados, estira del todo."), HX2("Fondos en una silla", "Codos atrás, baja controlando.")]],
  [/extension de cuadriceps|cuadriceps/, [HX2("Sentadilla isométrica en pared", "Rodillas a 90°, empuja el suelo."), HX2("Sissy squat con apoyo", "Agárrate a una puerta, rodillas adelante y baja despacio.")]],
  [/curl femoral|isquio|nordico/, [HX2("Curl nórdico con los pies bajo el sofá", "Baja lo más lento que puedas y ayúdate con las manos."), HX2("Curl de isquios deslizando con toalla", "Tumbado, cadera arriba, lleva los talones hacia ti.")]],
  [/bici|eliptica|cinta|ergometro|skierg|assault|bici de aire/, [HX2("Comba", "Saltos cortos y ritmo constante."), HX2("Skipping en el sitio", "Rodillas arriba, ritmo constante."), HX2("Jumping jacks", "Ritmo constante, aterriza suave."), HX2("Burpees", "A ritmo que puedas mantener.")]],
  [/dominada|jalon|remo/, [HX2("Remo invertido bajo una mesa", "Mesa firme: tira del pecho hacia el borde."), HX2("Remo con mochila cargada", "Inclínate, tira de la mochila hacia la cadera.")]],
  [/press|pecho|banca|flexion/, [HX2("Flexiones", "Cuerpo en bloque, pecho al suelo."), HX2("Flexiones con pies elevados", "Pies en una silla, cuerpo recto.")]],
  [/sentadilla|prensa|thruster/, [HX2("Sentadilla con mochila cargada", "Mochila delante del pecho, baja controlando."), HX2("Sentadilla búlgara en el sofá", "Pie de atrás en el sofá, baja recto."), HX2("Sentadilla con pausa", "2 s abajo y sube fuerte.")]],
  [/peso muerto|hip thrust|rumano|buenos dias|good morning/, [HX2("Peso muerto rumano a una pierna", "Cadera atrás, espalda recta."), HX2("Hip thrust a una pierna en el sofá", "Espalda en el sofá, pausa arriba.")]],
  [/hombro|militar|push press/, [HX2("Flexiones pica", "Cadera alta, cabeza hacia el suelo entre las manos."), HX2("Press de hombro con mochila", "Mochila agarrada por los lados, empuja arriba.")]],
  [/curl|biceps/, [HX2("Curl con mochila cargada", "Codos pegados, sube y baja lento.")]],
  [/gemelo/, [HX2("Elevación de gemelos a una pierna en un escalón", "Sube alto y baja lento.")]],
];
function homeCands(name, eq, prog) {
  const n = plain(baseName(name)), out = [], seen = new Set([n]);
  const add = (arr) => (arr || []).forEach((x) => { const k = plain(x.n); if (!seen.has(k) && eqOk(x.n, eq, x.c) && !(prog === 5 && x.no5)) { seen.add(k); out.push(x); } });
  const f = famOf(name, prog), pr = EQ_PROBE.find(([re]) => re.test(n)), fb = EQ_FB.find(([re]) => re.test(n));
  const h = pr && famOf(pr[1], 3), g = pr && famOf(pr[1], 4), cardio = /bici|eliptica|cinta|ergometro|skierg|assault|bici de aire|wall ball/.test(n);
  if (cardio && fb) add(fb[1]);
  if (h) add([...h.pool, ...(h.more || [])]);
  if (fb) add(fb[1]);
  if (f) add([...f.pool, ...(f.more || [])]);
  if (g) add([...g.pool, ...(g.more || [])]);
  // primero los que usan su material (más carga), luego los de peso corporal
  const ld = (x) => eqNeeds(x.n + " · " + (x.c || "")).length;
  return [...out.filter(ld), ...out.filter((x) => !ld(x))];
}
function homeAdapt(e, eq, seed, used, prog) {
  if ([6, 7].includes(prog) || e[2] === "sec" || eqOk(e[0], eq, e[1])) return null;
  const all = homeCands(e[0], eq, prog), free = all.filter((x) => !used || !used.has(plain(x.n)));
  const list = free.length ? free : all; if (!list.length) return [e[0], `⚠️ Necesita material que no tienes: díselo a tu entrenador. ${e[1] || ""}`, e[2], e[3]];
  const ld = (x) => eqNeeds(x.n + " · " + (x.c || "")).length, top = list.filter(ld).length ? list.filter(ld) : list;
  const pick = top[seed % Math.min(top.length, 4)]; if (used) used.add(plain(pick.n));
  return [pick.n, (pick.c || e[1] || "") + (ld(pick) ? "" : " Si te resulta fácil: más repeticiones o baja en 3 s."), e[2], pick.n];
}
// Series y repeticiones con los ajustes (series ±, intensidad moderada)
function personalDose(pz, dose) {
  let [main, extra] = String(dose).split(" · ");
  // Ajuste de series del objetivo o del entrenador: nunca baja de 2 series (si el plan ya trae 1, se queda en 1)
  if (pz.sets) main = main.replace(/^(\d+)(?=\s*(?:[×x]\s*\d|series\b))/, (m, n) => String(Math.min(6, Math.max(Math.min(2, +n), +n + pz.sets))));
  if (pz.cap && extra) extra = extra.replace(/RPE\s*(\d+)(–\d+)?/g, (m, a, b) => (+a >= 8 || (b && +b.slice(1) >= 8) ? "RPE 6–7" : m)).replace(/\d+(–\d+)?\s*%\s*1RM/g, "carga moderada");
  return [main, extra];
}
function finisherHTML(pz) {
  if (!pz.fin) return "";
  const soft = (pz.zones || []).some((z) => z === "rodilla" || z === "tobillo") || pz.prog === 5;
  if (pz.home && !pz.home.includes("e")) return `<div class="sec">Final quemagrasa · 8–10 min</div><div class="ex"><span class="n">${soft ? "Intervalos suaves en casa" : "Intervalos en casa"}</span><span class="rx">8–10 min</span><span class="cue">${soft ? "1 min de marcha rápida en el sitio o subir y bajar un escalón, 1 min suave." : `30 s fuerte y 30 s suave: ${pz.home.includes("c") ? "comba, " : ""}skipping, jumping jacks o burpees. Termina con 2 minutos suaves.`}</span>${vid("hiit en casa sin material")}</div>`;
  return `<div class="sec">Final quemagrasa · 8–10 min</div><div class="ex"><span class="n">${soft ? "Bici o elíptica en intervalos" : "Intervalos en bici, remo o cuesta"}</span><span class="rx">8–10 min</span><span class="cue">${pz.prog === 5 ? "Ritmo cómodo: 1 min algo más rápido y 1 min suave." : "30 s fuerte y 30 s suave. Termina con 2 minutos suaves."}</span>${vid("intervalos bicicleta estática")}</div>`;
}

// Semana en la que va cada atleta según lo que ha hecho: un atleta nuevo empieza en la 1A.
// Si terminó todas las sesiones de su última semana, pasa a la siguiente.
// Semana por fecha: custom.start = lunes de su semana 1A (lo pone el entrenador). Sube sola cada lunes; tras la 4B vuelve a la 1A.
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const mondayOf = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
// Bloque (vuelta de 8 semanas) por calendario: 0 = primer bloque. null si el atleta no tiene fecha de inicio.
function calLap(a) {
  const st = a?.custom?.start; if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(st)) return null;
  const [y, m, d] = st.split("-").map(Number), n = Math.floor((mondayOf() - new Date(y, m - 1, d)) / (7 * 864e5));
  return n < 0 ? 0 : Math.floor(n / 8);
}
let planLap = 0;   // bloque de la semana que se está viendo (cambia la selección de ejercicios)
function calWeek(a) {
  const st = a?.custom?.start; if (!st || !/^\d{4}-\d{2}-\d{2}$/.test(st)) return null;
  const [y, m, d] = st.split("-").map(Number), n = Math.floor((mondayOf() - new Date(y, m - 1, d)) / (7 * 864e5));
  return n < 0 ? 1 : (n % 8) + 1;
}
const startFor = (w) => { const x = mondayOf(); x.setDate(x.getDate() - (w - 1) * 7); return isoDay(x); };
function autoWeek(who = me, D = done) {
  const cw = calWeek(who); if (cw) return cw;
  if (!sessionsFor(P, who, 1).length) return 1;
  let last = 0; for (let w = 1; w <= 8; w++) if (sessionsFor(P, who, w).some((d) => D[`${w}-${d.key}`])) last = w;
  if (!last) return 1;
  return sessionsFor(P, who, last).every((d) => D[`${last}-${d.key}`]) ? Math.min(8, last + 1) : last;
}
// Sesiones hechas y totales de las 8 semanas
function doneCount(prog, a, D) {
  let n = 0, t = 0; for (let w = 1; w <= 8; w++) { const sd = sessionsFor(prog, a, w); t += sd.length; n += sd.filter((d) => D[`${w}-${d.key}`]).length; }
  return [n, t];
}
// Musculación: bloque de carrera al final del 3.er día de entrenamiento de la semana
const RUN = [ // por fase: [iniciación, intermedio, avanzado/competición]
  ["10 × (1 min corriendo + 1 min andando)", "15–20 min de carrera suave", "20 min de carrera suave"],
  ["8 × (2 min corriendo + 1 min andando)", "20–25 min de carrera suave", "25–30 min de carrera suave"],
  ["6 × (1 min a buen ritmo + 2 min andando)", "5 min suave + 6 × (1 min rápido + 1 min suave) + 5 min suave", "5 min suave + 8 × (1 min rápido + 1 min suave) + 5 min suave"],
  ["15 min alternando correr y andar", "15 min de carrera suave", "15–20 min de carrera suave"],
];
function runHTML(pz, phase, level) {
  const soft = (pz.zones || []).some((z) => ["rodilla", "tobillo", "isquio"].includes(z));
  const t = RUN[phase]?.[Math.min(2, level)] || RUN[0][0];
  return `<div class="sec">Carrera · al terminar la sesión</div><div class="ex"><span class="n">${soft ? "Bici estática o elíptica (por tu lesión)" : "Carrera"}</span><span class="rx">${esc(t)}</span><span class="cue">${soft ? "Mismo tiempo y esfuerzo que la carrera, sin impacto." : "Ritmo suave: debes poder hablar mientras corres, salvo en los tramos rápidos. En cinta o en la calle."}</span>${vid(soft ? "bicicleta estática intervalos" : "técnica de carrera principiantes")}</div>`;
}
// % de la carga (1RM) según las repeticiones y el RPE/RIR de la fase. Solo ejercicios básicos con peso.
const PCT = [100, 100, 95, 92, 89, 86, 84, 81, 79, 76, 74, 71, 69, 67, 65, 63, 61, 59, 57, 55, 53];
const PCT_LIFT = /sentadilla (trasera|frontal|goblet|bulgara|hack)|^sentadilla goblet|peso muerto|press (banca|militar|inclinado|plano|de hombro|landmine|arnold)|push press|press de banca|sentadilla con pausa|peso muerto|log press|barra de eje|axle|viking press|rack pull|hip thrust|remo (con barra|con mancuerna|a una mano|en polea|en maquina)|jalon|prensa|zancada|step-up|thruster|dominadas lastradas/;
const PCT_NO = /banda|pallof|sin peso|asistid|isometr|cossack|lateral$|con saco|caminando$|alterna$|ligero/;
const PCT_POWER = { 1: ["55–60", "60–65", "70–75", "60"], 2: ["60–65", "65–70", "70–75", "60–65"] }; // push press, cargadas…
function pctFor(name, main, extra, phase) {
  if (![1, 2, 4, 6, 7, 8].includes(planProg)) return "";
  const n = plain(name); if (!PCT_LIFT.test(n) || PCT_NO.test(n)) return "";
  if (/push press|thruster/.test(n) && !/R[IP][RE]/.test(extra || "")) return PCT_POWER[planProg]?.[phase] || "";
  const m = String(main).match(/×\s*(\d+)(?:\s*[–-]\s*(\d+))?\s*$/); if (!m) return "";
  const r1 = +m[1], r2 = +(m[2] || m[1]);
  let x = String(extra || "").match(/RIR\s*(\d+)(?:\s*[–-]\s*(\d+))?/), q1, q2;
  if (x) { q1 = +x[1]; q2 = +(x[2] || x[1]); }
  else if ((x = String(extra || "").match(/RPE\s*(\d+)(?:\s*[–-]\s*(\d+))?/))) { q1 = 10 - +(x[2] || x[1]); q2 = 10 - +x[1]; }
  else return "";
  const at = (k) => PCT[Math.min(PCT.length - 1, Math.max(1, k))];
  const lo = Math.round(at(r2 + Math.max(q1, q2)) / 5) * 5, hi = Math.round(at(r1 + Math.min(q1, q2)) / 5) * 5;
  return lo === hi ? `${lo}` : `${lo}–${hi}`;
}
// =====================================================================
//  VARIEDAD SEMANAL: cada semana, ejercicios distintos con el mismo objetivo.
//  Semanas 1A–3A usan las rutinas A, B y C. Desde la 4A cada ejercicio se cambia
//  por otro de su misma familia (mismo patrón de movimiento y mismo material).
// =====================================================================
// «!» = no para post parto · «+» = solo como alternativa al cambiar (no entra en la variación semanal del plan)
const VX = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [n0, c] = l.split("|"); const extra = n0.trim().startsWith("+"), n = n0.trim().replace(/^\+/, ""); const no5 = n.startsWith("!"); return { n: n.replace(/^!/, ""), c: (c || "").trim(), no5, ...(extra ? { extra } : {}) }; });
// re: a qué ejercicios se aplica · ctx: gym (pádel, HYROX, musculación) o home (mantente activo, post parto)
const FAMILIES = [
  { re: /bulgara|zancada (inversa|atras|caminando|alterna|frontal)|zancadas? con saco|step-up(?! lateral)|sentadilla dividida/, ctx: "gym", pool: VX(`
    Sentadilla búlgara|Pie de atrás en el banco, baja recto y empuja con la pierna de delante.
    Zancada inversa con mancuernas|Paso atrás largo, rodilla de delante estable.
    Zancada caminando con mancuernas|Pasos largos y controlados, tronco erguido.
    Step-up al cajón con mancuernas|Sube empujando con el pie de arriba, sin impulsarte con el de abajo.
    Zancada frontal con mancuernas|Paso adelante, frena y vuelve con fuerza.
    Sentadilla dividida con barra|Pies fijos, baja vertical y controla la rodilla.
    Zancada en déficit|Pie de delante sobre un disco: más recorrido para el glúteo.
    Step-up alto con pausa|Cajón alto, pausa arriba de 1 s.` ) },
  { re: /bulgara|zancada (atras|alterna)|step-up|sentadilla dividida/, ctx: "home", pool: VX(`
    Zancada atrás|Paso atrás, baja controlando y vuelve.
    Zancada atrás con apoyo|Una mano en la pared o una silla para el equilibrio.
    Step-up a un escalón|Sube con todo el pie apoyado y baja despacio.
    Sentadilla dividida con apoyo|Pies fijos, baja recto apoyándote en una silla.
    Zancada alterna|Alterna piernas con ritmo cómodo.
    !Sentadilla búlgara en el sofá|Pie de atrás en el sofá, baja recto.
    !Zancada lateral suave|Paso al lado y vuelve, rodilla mirando a la punta del pie.
    +Sentadilla búlgara con barra|Barra en la espalda, tronco firme.
    +Sentadilla búlgara con pausa|2 s abajo, sube fuerte.
    +Zancada inversa con barra|Paso atrás largo, rodilla suave al suelo.
    +Zancada en multipower|Recorrido guiado, controla la bajada.
    +Split squat con mancuernas|Pies fijos, baja y sube recto.
    +Zancada caminando con barra|Pasos largos y tronco recto.
    +Step-up al cajón con barra|Empuja con la pierna de arriba.
    +Zancada inversa con kettlebell en el pecho|Peso delante, tronco alto.
    +Sentadilla búlgara con kettlebell a una mano|Peso en la mano contraria: más core.
    +Zancada frontal con salto pequeño|Solo si ya dominas la zancada.`) },
  { re: /zancada lateral|cossack|step-up lateral/, ctx: "gym", pool: VX(`
    Zancada lateral con mancuerna|Cadera atrás y rodilla alineada con el pie.
    Sentadilla cossack|Baja hacia un lado con la otra pierna estirada.
    Step-up lateral al cajón|Sube de lado al cajón, rodilla estable.
    Zancada lateral con kettlebell en el pecho|Peso delante del pecho, tronco erguido.
    Zancada lateral deslizante|Pie en un deslizador o toalla, vuelve con el aductor.
    Zancada en diagonal hacia atrás|Paso atrás en diagonal, como en una recuperación de pista.
    +Zancada lateral con barra|Cadera atrás, rodilla sobre el pie.
    +Zancada lateral en polea baja|Agarre en el pecho, baja controlado.
    +Zancada lateral con salto suave|Empuja y vuelve al centro.
    +Step-up lateral con mancuernas|Sube de lado, baja despacio.
    +Sentadilla cossack con kettlebell|Peso delante como contrapeso.
    +Zancada lateral con pausa|2 s abajo, vuelve fuerte.`) },
  { re: /sentadilla (trasera|frontal|goblet|hack|con pausa|zercher)|^sentadilla goblet|prensa/, ctx: "gym", pool: VX(`
    Sentadilla trasera|Barra en la espalda, baja con el tronco firme.
    Sentadilla frontal|Barra delante, codos altos y tronco erguido.
    Sentadilla goblet|Mancuerna o kettlebell delante del pecho.
    Sentadilla hack|En máquina, espalda pegada al respaldo.
    Prensa de piernas|Recorrido completo sin despegar la zona lumbar.
    Sentadilla con pausa|Pausa de 2 s abajo, sube con fuerza.
    Sentadilla a caja con barra|Toca el cajón sin dejarte caer y sube.
    Sentadilla Zercher|Barra en el pliegue de los codos, tronco muy firme.
    +Sentadilla en multipower|Recorrido guiado, pies algo adelantados.
    +Sentadilla con safety bar|Espalda más recta, menos carga al hombro.
    +Sentadilla goblet con pausa|2 s abajo, tronco alto.
    +Prensa de piernas a una pierna|Recorrido sin dolor, rodilla alineada.
    +Sentadilla en péndulo|Máquina, recorrido profundo y controlado.
    +Sentadilla con kettlebells en rack|Dos pesas delante, core firme.
    +Sentadilla con barra a cajón alto|Baja hasta tocar y sube fuerte.
    +Sentadilla con tempo 3-1-1|3 s bajando, 1 s abajo, sube.
    +Sentadilla belt squat|Carga en la cadera, la espalda descansa.
    +Sentadilla frontal con mancuernas|Mancuernas en los hombros, codos altos.`) },
  { re: /sentadilla (goblet|a una silla|a caja|a una caja|al aire|con salto|sumo|con pausa)/, ctx: "home", pool: VX(`
    Sentadilla goblet|Peso delante del pecho, baja hasta donde controles.
    Sentadilla a una silla|Roza la silla y sube sin dejarte caer.
    Sentadilla al aire lenta|3 s bajando, 1 s subiendo.
    Sentadilla sumo con mancuerna|Pies abiertos, puntas hacia fuera.
    Sentadilla con pausa|Pausa de 2 s abajo.
    Sentadilla a caja|Siéntate en el cajón o silla baja y levántate con fuerza.`) },
  { re: /peso muerto a una pierna|peso muerto rumano a una pierna/, ctx: "any", pool: VX(`
    Peso muerto a una pierna|Cadera atrás, espalda recta y pierna de atrás estirada.
    Peso muerto a una pierna con kettlebell|Peso en la mano contraria a la pierna de apoyo.
    Peso muerto rumano con apoyo (kickstand)|Pie de atrás de puntillas para equilibrar.
    Peso muerto a una pierna con apoyo en la pared|Una mano en la pared para centrarte en el isquio.
    +Peso muerto a una pierna con mancuerna|Cadera cuadrada, espalda neutra.
    +Peso muerto a una pierna en polea baja|Agarre a una mano, controla el equilibrio.
    +Peso muerto a una pierna con barra|Más carga, solo si dominas el equilibrio.
    +Peso muerto a una pierna con banda|Ligero, para técnica y equilibrio.`) },
  { re: /peso muerto|buenos dias|pull-through/, ctx: "gym", pool: VX(`
    Peso muerto rumano|Cadera atrás, barra pegada a las piernas.
    Peso muerto convencional|Empuja el suelo, espalda neutra.
    Peso muerto con trap bar|Barra hexagonal, empuja con las piernas.
    Peso muerto con kettlebell|Bisagra de cadera con la espalda neutra.
    Peso muerto sumo|Pies abiertos, rodillas hacia fuera.
    Peso muerto rumano con mancuernas|Mancuernas pegadas a las piernas.
    Buenos días con barra|Rodillas un poco dobladas, cadera atrás.
    Pull-through en polea|De espaldas a la polea, extiende la cadera con el glúteo.
    +Peso muerto rumano con barra hexagonal|Cadera atrás, barra pegada.
    +Peso muerto rumano con kettlebells|Dos pesas, espalda neutra.
    +Peso muerto con déficit|Sobre un disco: más recorrido.
    +Peso muerto rumano en multipower|Recorrido guiado y controlado.
    +Hiperextensión inclinada (45°)|Cadera como bisagra, glúteo arriba.
    +Buenos días con mancuerna en el pecho|Ligero, cadera atrás.
    +Peso muerto rack pull|Desde rodillas: carga alta sin recorrido largo.
    +Peso muerto rumano con pausa|1 s abajo sin perder la espalda.`) },
  { re: /peso muerto|buenos dias/, ctx: "home", pool: VX(`
    Peso muerto rumano con mancuernas|Cadera atrás y espalda recta.
    Buenos días con banda|Banda bajo los pies y por detrás del cuello.
    Peso muerto con kettlebell o garrafa|Bisagra de cadera, empuja con los talones.
    Peso muerto rumano ligero|Poco peso, recorrido controlado.
    Peso muerto rumano con banda|Banda bajo los pies, extiende la cadera con el glúteo.`) },
  { re: /hip thrust|puente de gluteo(?! con exhalacion)|patada de gluteo|frog pump/, ctx: "gym", pool: VX(`
    Hip thrust|Espalda en el banco, aprieta glúteo arriba 1 s.
    Hip thrust con barra|Barbilla al pecho y costillas abajo.
    Hip thrust a una pierna|Una pierna, cadera nivelada.
    Hip thrust con pausa|Pausa de 2 s arriba.
    Puente de glúteo con barra|Desde el suelo, empuja con los talones.
    Hip thrust en máquina|Recorrido completo y controlado.
    Patada de glúteo en polea|Tobillera en la polea, lleva la pierna atrás sin arquear.
    Frog pump con mancuerna|Plantas de los pies juntas, rodillas fuera.
    +Hip thrust con banda en rodillas|Empuja las rodillas hacia fuera.
    +Hip thrust con mancuerna|Mancuerna en la cadera.
    +Puente de glúteo a una pierna con peso|Cadera nivelada.
    +Hip thrust con pies elevados|Más recorrido para el glúteo.
    +Hiperextensión para glúteo|Espalda redonda arriba, aprieta glúteo.
    +Kickback de glúteo en máquina|Sin arquear la espalda.
    +Hip thrust en multipower|Recorrido guiado.
    +Puente de glúteo con kettlebell|Pausa arriba 1 s.`) },
  { re: /hip thrust|puente de gluteo(?! con exhalacion)/, ctx: "home", pool: VX(`
    Puente de glúteo|Aprieta glúteo arriba 1 s.
    Puente de glúteo a una pierna|Cadera nivelada.
    Puente de glúteo con banda|Banda en las rodillas, empuja hacia fuera.
    Puente de glúteo con pausa|Pausa de 3 s arriba.
    Hip thrust en el sofá|Espalda en el sofá, empuja con los talones.
    Puente de glúteo con pies elevados|Pies en una silla o escalón.`) },
  { re: /curl femoral|curl nordico/, ctx: "gym", pool: VX(`
    Curl femoral tumbado|Cadera pegada al banco, baja en 3 s.
    Curl femoral sentado|Muslos bien sujetos, recorrido completo.
    Curl femoral a una pierna|Una pierna, controla la bajada.
    Curl nórdico asistido|Baja lo más lento que puedas, ayúdate con las manos.
    Curl femoral con fitball|Talones en la pelota, cadera arriba.
    Deslizamiento de isquios con toalla|Talones sobre toallas, desliza y recoge.
    +Curl femoral de pie en máquina|Una pierna, sube y baja lento.
    +Curl nórdico con banda|La banda te ayuda a bajar lento.
    +Curl femoral con banda tumbado|Ligero, controla la bajada.
    +Puente de isquios con talones en banco|Cadera arriba, empuja con talones.
    +Curl femoral excéntrico|Sube con dos, baja con una pierna en 3 s.
    +Peso muerto con piernas rectas ligero|Siente el estiramiento detrás.`) },
  { re: /extension de cuadriceps/, ctx: "gym", pool: VX(`
    Extensión de cuádriceps|Pausa de 1 s arriba.
    Extensión de cuádriceps a una pierna|Una pierna, bajada lenta.
    Extensión de cuádriceps con pausa|2 s arriba apretando.
    Sentadilla sissy asistida|Agarrado a un soporte, rodillas adelante y tronco recto.
    Sentadilla española con banda|Banda detrás de las rodillas, tronco vertical.
    +Extensión de cuádriceps con banda|Sentado, estira la rodilla del todo.
    +Sentadilla sissy|Rodillas adelante, tronco recto.
    +Extensión de cuádriceps excéntrica|Sube con dos, baja con una en 3 s.
    +Step-down lateral|Baja despacio desde el escalón.
    +Prensa con pies bajos|Más trabajo de cuádriceps.
    +Sentadilla en pared con balón|Isometría o recorrido corto.`) },
  { re: /gemelo|elevacion de talones/, ctx: "gym", pool: VX(`
    Elevación de gemelos de pie|Sube alto y baja lento.
    Gemelo sentado|Rodillas a 90°, pausa arriba.
    Elevación de gemelos a una pierna|Una pierna, recorrido completo.
    Gemelo en prensa|Solo los tobillos se mueven.
    Gemelo en escalón con pausa|Talón por debajo del escalón, pausa abajo.
    Elevación de talones con salto suave|Rebotes cortos y elásticos.
    +Gemelo en multipower|Pausa arriba y abajo.
    +Gemelo con mancuerna a una pierna en escalón|Recorrido completo.
    +Gemelo en máquina de pie|Lento y sin rebote.
    +Gemelo tipo burro|Tronco inclinado, estira bien.
    +Elevación de tibial (punta arriba)|Talones en el suelo, sube las puntas.
    +Saltos de comba suaves|Contacto corto, tobillos firmes.`) },
  { re: /elevacion de talones|gemelo/, ctx: "home", pool: VX(`
    Elevación de talones|Sube alto y baja lento.
    Elevación de talones a una pierna|Apóyate en la pared.
    Elevación de talones en escalón|Talón por debajo del escalón.
    Elevación de talones con pausa|2 s arriba.`) },
  { re: /abduccion|paso lateral con banda|almeja|elevacion lateral de pierna|monster walk/, ctx: "gym", pool: VX(`
    Abducción de cadera en máquina|Empuja hacia fuera con el glúteo.
    Paso lateral con banda|Banda en las rodillas, pasos cortos.
    Monster walk con banda|Pasos en diagonal, rodillas hacia fuera.
    Abducción en polea|Tobillera, lleva la pierna al lado.
    Abducción sentado con banda|Banda en las rodillas, abre y aguanta.
    +Abducción tumbado de lado con tobillera|Pierna recta, sube lento.
    +Abducción de pie en máquina|Tronco recto, sin balancear.
    +Almeja con banda|Rodillas dobladas, abre sin girar la cadera.
    +Paso lateral en sentadilla con banda|Bajo y con tensión en la banda.
    +Plancha lateral con abducción|Sube la pierna de arriba.
    +Hip airplane (avión de cadera)|Equilibrio a una pierna y gira la cadera.`) },
  { re: /abduccion|paso lateral con banda|almeja|elevacion lateral de pierna|monster walk/, ctx: "home", pool: VX(`
    Paso lateral con banda|Banda en las rodillas, pasos cortos.
    Almeja (clamshell)|Tumbado de lado, abre la rodilla sin girar la cadera.
    Elevación lateral de pierna tumbada|Pierna estirada, sube sin girar.
    Monster walk con banda|Pasos en diagonal, rodillas hacia fuera.
    Abducción sentado con banda|Banda en las rodillas, abre y aguanta.`) },
  { re: /escaladores|burpee sin salto|jumping jacks|skipping|sentadilla con salto suave|boxeo de sombra|rodillas al pecho de pie/, ctx: "home", pool: VX(`
    Escaladores|Rodillas al pecho, cadera baja.
    Burpee sin salto|Baja, estira las piernas atrás y vuelve.
    Jumping jacks (o sin salto)|Abre y cierra brazos y piernas.
    Skipping suave o comba|Rodillas a la altura de la cadera.
    !Sentadilla con salto suave|Aterriza suave.
    Boxeo de sombra|Golpes al aire con desplazamiento.
    Rodillas al pecho de pie|Alterna rápido con los brazos.`) },
  { re: /equilibrio|talon-punta/, ctx: "home", pool: VX(`
    Equilibrio a una pierna|Cerca de una pared por si acaso.
    Equilibrio en tándem|Un pie justo delante del otro.
    Caminar talón-punta|En línea recta, mirada al frente.
    Equilibrio a una pierna con alcance|Toca delante, al lado y atrás con la otra pierna.
    Equilibrio sobre un cojín|Superficie blanda, rodilla suave.
    Equilibrio a una pierna con ojos cerrados|Solo si ya controlas con los ojos abiertos.`) },
  // Prevención de lesiones (pádel y resto): hombro, muñeca y codo, rodilla y aductor
  { re: /rotacion externa|face pull|y-t-w|pull-apart|pajaros con banda/, ctx: "any", pool: VX(`
    Rotación externa de hombro con banda|Codo pegado al cuerpo, gira hacia fuera.
    Face pull con banda|Codos altos, tira hacia la cara.
    Y-T-W tumbado boca abajo|Dibuja las letras con los brazos, pulgares arriba.
    Rotación externa a 90° con banda|Brazo en cruz y codo a 90°, gira hacia arriba.
    Pull-apart con banda|Separa la banda a la altura del pecho.
    Rotación externa tumbado de lado|Mancuerna ligera, codo pegado.
    +Rotación externa en polea|Codo pegado, lento.
    +Rotación externa con mancuerna tumbado|Peso ligero, sin dolor.
    +W con banda|Codos abajo, aprieta escápulas.
    +Remo con rotación externa|Remo y gira los antebrazos arriba.
    +Retracción escapular en polea|Solo junta escápulas, brazos rectos.
    +Elevación en Y en banco inclinado|Peso muy ligero, pulgares arriba.`) },
  { re: /muneca|pronacion|supinacion|antebrazo/, ctx: "any", pool: VX(`
    Extensión excéntrica de muñeca|Sube con ayuda y baja lento en 4 s.
    Pronación y supinación con mancuerna|Agarra por un extremo y gira despacio.
    Flexión de muñeca con mancuerna|Antebrazo apoyado, sube y baja.
    Desviación radial con martillo o mancuerna|Sube la punta hacia el techo.
    Apretar pelota de pádel|Aprieta 5 s y suelta, para el agarre.
    +Rodillo de muñeca|Enrolla y desenrolla despacio.
    +Pinza con disco|Sujeta un disco con los dedos.
    +Flexión de muñeca con barra|Antebrazos apoyados.
    +Extensión de muñeca con banda|Lento, sin dolor.
    +Giro de muñeca con pala|Pronación y supinación con la pala.
    +Colgarse de una barra|Agarre fuerte 20–30 s.`) },
  { re: /sentadilla espanola|isometria de cuadriceps|step-down/, ctx: "any", pool: VX(`
    Sentadilla española con banda|Banda detrás de las rodillas, tronco vertical.
    Isometría de cuádriceps en pared|Espalda en la pared, rodillas a 60°.
    Step-down excéntrico|Desde un escalón, baja el talón al suelo en 3 s.
    Extensión de cuádriceps isométrica|Aguanta arriba 20–30 s.
    +Sentadilla isométrica en pared|Rodillas a 90°, sin dolor.
    +Step-down frontal|Baja muy despacio desde el escalón.
    +Prensa a una pierna con recorrido corto|Sin dolor, controla la bajada.
    +Extensión de cuádriceps isométrica a una pierna|Empuja 30–45 s.`) },
  { re: /copenhague|aductor/, ctx: "any", noProg: [5], pool: VX(`
    Copenhague en banco (rodilla apoyada)|Cadera alta, cuerpo en línea.
    Isometría de aductores con balón|Balón entre las rodillas, aprieta 5 s.
    Copenhague corto con pausa|Rodilla apoyada, aguanta 10–15 s.
    Aducción en polea|Tobillera, lleva la pierna hacia dentro.
    +Copenhague con pierna recta|Más difícil, solo si no duele.
    +Aducción en máquina|Lento y controlado.
    +Aducción con banda de pie|Pierna recta, cruza por delante.
    +Sentadilla sumo con pausa|Rodillas fuera, aductores trabajando.
    +Plancha lateral con pierna de arriba en banco|Variante de Copenhague más suave.`) },
  { re: /fondos en paralelas|fondos asistidos/, ctx: "gym", pool: VX(`
    Fondos en paralelas|Tronco algo inclinado, baja a 90°.
    Fondos asistidos|Con banda o máquina, recorrido completo.
    Flexiones con pies elevados|Pies en un banco, cuerpo recto.
    Press banca agarre cerrado|Manos al ancho de hombros, codos pegados.
    +Fondos en máquina|Recorrido controlado.
    +Press banca agarre cerrado con mancuernas|Codos pegados.
    +Flexiones diamante|Manos juntas, codos atrás.
    +Fondos con pies en banco|Peso corporal, sin dolor de hombro.`) },
  { re: /press (banca|plano|inclinado|de pecho)|floor press|flexiones lastradas|press en maquina de pecho/, ctx: "gym", pool: VX(`
    Press banca|Escápulas juntas, barra al pecho controlada.
    Press plano con mancuernas|Baja hasta el pecho, sube juntándolas.
    Press inclinado con barra|Banco a 30°, barra a la parte alta del pecho.
    Press inclinado con mancuernas|Banco a 30°, codos a 45°.
    Floor press con mancuernas|Tumbado en el suelo, codos tocan suave.
    Press de pecho en máquina|Recorrido completo, sin bloquear.
    Flexiones lastradas|Disco en la espalda, cuerpo en bloque.
    Press inclinado a una mano|Una mancuerna, el core no deja girar.
    +Press banca con pausa|1 s en el pecho.
    +Press banca en multipower|Recorrido guiado.
    +Press inclinado en máquina|Respaldo inclinado, empuja recto.
    +Press con mancuernas agarre neutro|Palmas enfrentadas, más amable con el hombro.
    +Press declinado con mancuernas|Ligera declinación.
    +Press en suelo con barra|Codos tocan el suelo, para y empuja.
    +Press de pecho en polea de pie|Un paso adelante, empuja al frente.
    +Press a una mano con mancuerna|Core firme, no gires.
    +Flexiones con banda|La banda añade resistencia arriba.
    +Press Svend (disco apretado)|Aprieta el disco y empuja al frente.`) },
  { re: /flexiones|press de pecho|press .*encimera/, ctx: "home", pool: VX(`
    Flexiones inclinadas|Manos en una mesa o banco, cuerpo recto.
    Flexiones (en suelo o de rodillas)|Pecho al suelo, codos a 45°.
    Press de pecho con mancuernas|Tumbado en el suelo o banco.
    Flexiones inclinadas en la encimera|Cuerpo recto, baja el pecho a la encimera.
    Press de pecho con banda|Banda por la espalda, empuja al frente.
    Flexiones con pausa abajo|Pausa de 1 s cerca del suelo.`) },
  { re: /aperturas|cruce de poleas|pec deck/, ctx: "gym", pool: VX(`
    Aperturas en polea|Brazos un poco doblados, abraza un árbol.
    Cruce de poleas|Junta las manos delante del pecho.
    Pec deck|Pausa de 1 s con los brazos juntos.
    Aperturas con mancuernas|Baja abriendo hasta notar el pecho estirado.
    Aperturas inclinadas con mancuernas|Banco a 30°.
    Cruce de poleas de abajo arriba|Poleas bajas, sube hacia la barbilla.
    +Aperturas en máquina a una mano|Lento y con pausa al cerrar.
    +Aperturas en suelo con mancuernas|Los codos paran en el suelo.
    +Cruce de poleas de arriba abajo|Cierra delante de la cadera.
    +Aperturas con banda|Ligero, con pausa.
    +Squeeze press con mancuernas|Aprieta las mancuernas entre sí.`) },
  { re: /press (militar|arnold|de hombro|landmine)/, ctx: "gym", pool: VX(`
    Press militar de pie|Glúteo apretado, barra por encima de la cabeza.
    Press militar con mancuernas|Sentado o de pie, sin arquear la espalda.
    Press Arnold|Gira las palmas mientras subes.
    Press de hombro en máquina|Recorrido completo y controlado.
    Press landmine a una mano|Barra en ángulo, empuja hacia arriba y adelante.
    Press de hombro a una mano|De pie, el core no deja inclinarse.
    Press Z sentado en el suelo|Sin respaldo: tronco firme.
    +Press militar en multipower|Recorrido guiado.
    +Press de hombro con kettlebell|Muñeca recta, codo delante.
    +Press de hombro sentado con mancuernas|Respaldo recto.
    +Press de hombro en polea|Empuje arriba controlado.
    +Press Arnold sentado|Gira mientras subes.
    +Press de hombro con agarre neutro|Palmas enfrentadas: más cómodo.
    +Push press ligero|Ayúdate de las piernas.`) },
  { re: /press de hombro/, ctx: "home", pool: VX(`
    Press de hombro con mancuernas|Sin arquear la espalda.
    Press de hombro sentada|Espalda apoyada.
    Press de hombro con banda|Banda bajo los pies, empuja arriba.
    Press de hombro a una mano|Un brazo cada vez, abdomen firme.`) },
  { re: /elevacion(es)? lateral(es)?(?! de pierna)/, ctx: "any", pool: VX(`
    Elevaciones laterales|Sube hasta los hombros, sin impulso.
    Elevación lateral en polea|Tensión constante.
    Elevaciones laterales con pausa|1 s arriba.
    Elevación lateral inclinada|Agarrado a un soporte, cuerpo inclinado.
    Elevación lateral en máquina|Codos guían el movimiento.
    Elevaciones laterales con banda|Banda bajo el pie.
    +Elevaciones laterales sentado|Sin impulso.
    +Elevación lateral a una mano en polea|Cruza el cable por delante.
    +Elevación lateral con kettlebell|Lento, codo algo doblado.
    +Elevación frontal con disco|Hasta la altura de los hombros.
    +Elevación lateral tumbado de lado|Ligero, sube hasta la horizontal.
    +Elevación en Y con mancuernas|Pulgares arriba, peso ligero.`) },
  { re: /pajaros|reverse pec deck/, ctx: "gym", pool: VX(`
    Pájaros con mancuernas|Inclinado, abre los brazos con los codos suaves.
    Pájaros en polea|Cruza los cables y abre.
    Reverse pec deck|Pausa con los brazos abiertos.
    Face pull|Codos altos, tira hacia la cara.
    Y en banco inclinado|Boca abajo, sube los brazos en Y.
    +Pájaros sentado inclinado|Pecho sobre las rodillas.
    +Pájaros a una mano en polea|Cruza el cable.
    +Pájaros con banda|Brazos rectos, aprieta escápulas.
    +Pájaros en banco inclinado boca abajo|Pecho apoyado.
    +Remo alto con cuerda|Codos altos y abiertos.`) },
  { re: /dominadas|jalon/, ctx: "gym", pool: VX(`
    Dominadas o jalón al pecho|Pecho arriba, lleva los codos a los bolsillos.
    Jalón agarre estrecho|Agarre en V, baja al pecho.
    Jalón agarre neutro|Palmas enfrentadas, codos hacia abajo.
    Dominadas asistidas|Con banda o máquina, recorrido completo.
    Jalón a una mano|Un brazo, gira un poco el tronco al final.
    Dominadas supinas o jalón supino|Palmas hacia ti, bíceps y dorsal.
    Jalón con brazos rectos en polea|Brazos estirados, baja con el dorsal.
    +Jalón en máquina convergente|Codos hacia las costillas.
    +Dominadas con goma|La goma te ayuda.
    +Dominadas negativas|Sube saltando, baja en 3–5 s.
    +Jalón tras nuca ligero|Solo sin molestia de hombro.
    +Jalón de rodillas en polea a una mano|Gira un poco al bajar.
    +Dominadas australianas (remo invertido)|Cuerpo recto bajo la barra.
    +Jalón agarre ancho|Pecho arriba.`) },
  { re: /jalon|pull-apart/, ctx: "home", pool: VX(`
    Jalón con banda|Banda alta, lleva los codos abajo.
    Jalón con banda de rodillas|De rodillas, tira hacia el pecho.
    Pull-apart con banda|Separa la banda a la altura del pecho.
    Jalón con banda a una mano|Un brazo, sin girar el tronco.`) },
  { re: /remo (con barra|con mancuerna|a una mano|en polea|en maquina|invertido|pendlay|meadows)/, ctx: "gym", pool: VX(`
    Remo con barra|Espalda inclinada y firme, barra al ombligo.
    Remo con mancuerna|Apoyado en el banco, codo hacia la cadera.
    Remo en polea baja|Pecho alto, junta las escápulas.
    Remo en máquina con pecho apoyado|La espalda baja descansa.
    Remo invertido|Cuerpo recto bajo la barra, pecho a la barra.
    Remo Pendlay|Desde el suelo cada repetición, explosivo.
    Remo en polea a una mano|Gira un poco al final.
    Remo Meadows|Barra en esquina, tirón a una mano.
    +Remo con mancuerna en banco inclinado|Pecho apoyado.
    +Remo en T|Espalda neutra, tira hacia el abdomen.
    +Remo sentado agarre ancho|Codos abiertos.
    +Remo en polea alta a la cara|Tira hacia los ojos.
    +Remo con kettlebell|Una mano, sin girar.
    +Remo gorila con kettlebells|Alterna brazos, espalda firme.
    +Remo en TRX|Cuerpo recto, tira con la espalda.
    +Remo Yates|Barra al ombligo, tronco algo erguido.
    +Remo Seal (tumbado en banco)|Sin ayudarte de la espalda baja.`) },
  { re: /remo (con banda|con mancuerna|invertido en mesa)/, ctx: "home", pool: VX(`
    Remo con banda elástica|Junta las escápulas al final.
    Remo con mancuerna apoyada|Una mano en una silla, codo a la cadera.
    Remo invertido en mesa|Debajo de una mesa firme, pecho al borde.
    Remo con banda a una mano|Sin girar el tronco.
    Remo con banda sentada|Piernas estiradas, banda en los pies.`) },
  { re: /pullover/, ctx: "gym", pool: VX(`
    Pullover en polea|Brazos casi rectos, baja con el dorsal.
    Pullover con mancuerna|Tumbado en el banco, estira y vuelve.
    Pullover con banda|Banda alta, brazos rectos.
    +Pullover en máquina|Recorrido completo.
    +Jalón con brazos rectos con cuerda|Codos casi rectos.
    +Pullover con kettlebell|Ligero, controla la bajada.
    +Pullover a una mano en polea|Lento.`) },
  { re: /^curl (con|martillo|inclinado|predicador|concentrado|en polea|de biceps|arana)/, ctx: "gym", pool: VX(`
    Curl con barra|Codos pegados, sin balancear.
    Curl con barra Z|Agarre cómodo para las muñecas.
    Curl martillo|Palmas enfrentadas.
    Curl inclinado con mancuernas|Brazos colgando por detrás del cuerpo.
    Curl predicador|Brazos apoyados, baja del todo.
    Curl concentrado|Codo en el muslo, pausa arriba.
    Curl en polea|Tensión constante.
    Curl araña|Pecho apoyado en el banco inclinado.
    +Curl martillo en polea con cuerda|Codos quietos.
    +Curl Bayesian en polea|Brazo detrás del cuerpo.
    +Curl con kettlebell|Agarre en el asa.
    +Curl 21|7 abajo, 7 arriba, 7 completos.
    +Curl Zottman|Sube supino, baja prono.
    +Curl inverso con barra Z|Antebrazo y braquial.
    +Curl con banda|Tensión constante.`) },
  { re: /^curl (de biceps|martillo|con banda)/, ctx: "home", pool: VX(`
    Curl de bíceps|Codos pegados al cuerpo.
    Curl martillo|Palmas enfrentadas.
    Curl con banda|Banda bajo los pies.
    Curl alterno con pausa|1 s arriba cada brazo.`) },
  { re: /triceps|press frances|fondos en (silla|banco)/, ctx: "any", pool: VX(`
    Extensión de tríceps en polea|Codos quietos, estira del todo.
    Extensión de tríceps en polea con cuerda|Separa la cuerda abajo.
    Extensión de tríceps sobre la cabeza|Codos apuntando al frente.
    Press francés|Barra Z a la frente, codos quietos.
    Patada de tríceps|Inclinado, estira el brazo atrás.
    Fondos entre bancos|Hombros abajo, baja a 90°.
    Extensión de tríceps con banda|Banda alta, estira hacia abajo.
    +Extensión de tríceps a una mano en polea|Codo quieto.
    +Press JM|Entre press cerrado y press francés.
    +Extensión de tríceps tumbado con mancuernas|Codos al techo.
    +Extensión de tríceps sobre la cabeza en polea|Codos cerca de la cabeza.
    +Patada de tríceps en polea|Brazo pegado.
    +Flexiones diamante|Codos atrás.`) },
  { re: /encogimientos/, ctx: "gym", pool: VX(`
    Encogimientos con mancuernas|Sube los hombros a las orejas, pausa.
    Encogimientos con barra|Sin girar los hombros.
    Farmer's carry pesado|Camina erguido 30–40 m.
    +Encogimientos en multipower|Sube recto y pausa.
    +Encogimientos en polea|Sin girar los hombros.
    +Encogimientos con trap bar|Brazos rectos, sube y pausa.`) },
  { re: /^farmer|suitcase|paseo de camarero/, ctx: "gym", noProg: [2], pool: VX(`
    Farmer's carry a una mano|No te inclines hacia el peso.
    Farmer's carry pesado|Pasos cortos, hombros atrás.
    Suitcase carry|Un peso a un lado, tronco recto.
    Paseo de camarero|Kettlebell por encima de la cabeza, brazo firme.
    Carry en rack con kettlebells|Pesos a la altura del pecho.
    +Carry por encima de la cabeza|Brazo recto, costillas abajo.
    +Carry con kettlebell boca abajo|Muñeca firme, hombro estable.
    +Carry con trap bar|Pesado y erguido.
    +Carry cruzado (una arriba, una abajo)|Core firme.`) },
  { re: /press pallof|pallof press|lenador|arrastre de disco|toques de hombro/, ctx: "any", pool: VX(`
    Press Pallof|Empuja al frente sin dejar que te gire.
    Pallof press con giro|Lleva las manos de lado a lado sin girar la cadera.
    Leñador con banda o polea|Gira desde la cadera, brazos rectos.
    Toques de hombro en plancha|Sin mover la cadera.
    Plancha con arrastre de disco|Arrastra el disco de lado a lado.
    Pallof press de rodillas|Medio arrodillado, tronco firme.
    +Pallof press con paso lateral|Da pasos sin girar.
    +Pallof en isométrico|Brazos estirados 20–30 s.
    +Pallof press en media rodilla|Una rodilla en el suelo.
    +Pallof press por encima de la cabeza|Sube los brazos sin girar.
    +Anti-rotación con banda caminando|Camina de lado con tensión.`) },
  { re: /plancha lateral/, ctx: "any", noProg: [5], pool: VX(`
    Plancha lateral|Cuerpo en línea.
    Plancha lateral con elevación de cadera|Sube y baja la cadera controlado.
    Plancha lateral con rodilla al pecho|Lleva la rodilla de arriba al pecho.
    Plancha lateral con rotación|Mano de arriba bajo el cuerpo y vuelve.
    +Plancha lateral con remo en polea|Plancha y tira con el brazo de arriba.
    +Plancha lateral en fitball|Más inestable.
    +Plancha lateral con pierna elevada|Abducción en plancha.
    +Plancha lateral con pies en banco|Más difícil.`) },
  { re: /^plancha( \(|$)|hollow|rueda abdominal/, ctx: "any", noProg: [5], pool: VX(`
    Plancha|Glúteo y abdomen apretados.
    Hollow hold o dead bug|Zona lumbar pegada al suelo.
    Rueda abdominal|Rodillas en el suelo, no arquees.
    Plancha con elevación de brazo|Alterna brazos sin mover la cadera.
    Plancha con caminata de manos|Baja y sube de codos a manos.
    +Plancha en fitball|Codos en el balón.
    +Rollout con barra|Desde rodillas, sin arquear.
    +Plancha RKC|Aprieta todo 10–20 s.
    +Plancha con toques de hombro|Sin girar la cadera.
    +Body saw en TRX|Adelante y atrás desde los codos.
    +Hollow rock|Balanceo en posición de barca.`) },
  { re: /dead bug|bird dog|superman/, ctx: "any", noProg: [5], pool: VX(`
    Dead bug|Zona lumbar pegada al suelo.
    Bird dog|Brazo y pierna contrarios, sin mover la cadera.
    Bird dog con pausa|2 s estirado.
    Superman|Brazos y piernas arriba, mirada al suelo.
    Dead bug con banda|Banda sujeta por encima, más tensión en el abdomen.
    +Dead bug con kettlebell|Brazos arriba sujetando la pesa.
    +Bird dog en banco|Sobre un banco: más equilibrio.
    +Dead bug en polea|Tensión de la polea por encima.
    +Bird dog con banda|Banda entre mano y pie.`) },
  { re: /russian twist|crunch bicicleta/, ctx: "any", pool: VX(`
    Russian twist con balón|Gira desde el tronco.
    Crunch bicicleta|Codo hacia la rodilla contraria, lento.
    Giro ruso con pies en el suelo|Más estable, mismo giro.
    Leñador con banda o polea|Gira desde la cadera.
    +Giro en polea alta a baja|Gira con la cadera.
    +Russian twist con disco|Pies apoyados si cuesta.
    +Rotación con landmine|Gira la cadera, brazos estirados.
    +Crunch lateral en polea|Inclina sin girar.`) },
  { re: /kettlebell swing|push press|thruster|cargada/, ctx: "gym", pool: VX(`
    Kettlebell swing|Empuje de cadera, brazos relajados.
    Push press con mancuernas|Pequeña flexión de piernas y empuja arriba.
    Cargada colgante con mancuernas|Salto y recibe en los hombros.
    Kettlebell swing a una mano|El core no deja girar.
    Thruster con mancuernas|Sentadilla y empuje en un solo gesto.
    Push press|Barra: flexión rápida y empuje explosivo.
    +Swing con mancuerna|Cadera atrás, empuja fuerte.
    +Arranque con mancuerna a una mano|Desde abajo, rápido arriba.
    +Clean con kettlebell|Recibe la pesa en el pecho.
    +Wall-less thruster ligero|Sentadilla y empuje arriba.
    +Salto con trap bar ligero|Explosivo, aterriza suave.
    +Jump squat con mancuernas ligeras|Salta y aterriza controlado.`) },
  { re: /salto vertical|squat jump|pogo|split jumps|caida desde cajon|salto al cajon|tuck jump/, ctx: "gym", pool: VX(`
    Salto vertical con contramovimiento|Brazos arriba y aterriza suave.
    Squat jump (salto desde sentadilla)|Pausa abajo y salta.
    Saltos de tobillo (pogo jumps)|Rebotes rápidos con tobillos firmes.
    Saltos en zancada (split jumps)|Cambia de pierna en el aire.
    Caída desde cajón y estabiliza|Aterriza y aguanta 2 s.
    Salto al cajón|Sube de un salto y baja andando.
    Salto vertical a una pierna|Aterriza en la misma pierna y estabiliza.
    Salto con rodillas al pecho|Rodillas arriba, aterrizaje suave.
    +Salto al cajón desde sentado|Sin contramovimiento: arranque puro.
    +Salto de longitud a pies juntos|Aterriza y aguanta.
    +Salto en profundidad (drop jump)|Cae y rebota rápido. Solo nivel alto.
    +Salto vertical con banda de asistencia|Más rápido.
    +Saltos a la valla|Rodillas arriba, contacto corto.
    +Salto con pausa en sentadilla|Para 2 s abajo y salta.
    +Saltos de comba dobles|Muñecas rápidas.`) },
  { re: /skater|salto lateral a una pierna|saltos laterales/, ctx: "gym", pool: VX(`
    Skater jumps (salto lateral)|Salta de lado y frena en una pierna.
    Salto lateral a una pierna y estabiliza|Aguanta 2 s al caer.
    Saltos laterales sobre valla|Pies juntos, rápido.
    Salto lateral al cajón|Sube de lado, baja andando.
    Saltos laterales a dos pies sobre línea|Rápidos y cortos.
    Salto lateral con rebote|Salta, frena y vuelve sin pausa.
    +Skater con pausa|Aguanta 2 s al caer.
    +Salto lateral a cajón bajo|Sube de lado y estabiliza.
    +Bounds laterales|Saltos largos de un pie al otro.
    +Saltos laterales en zigzag|Rápidos y cortos.
    +Salto lateral con giro de 90°|Cae estable.`) },
  { re: /lanzamiento|slam|scoop/, ctx: "gym", pool: VX(`
    Rotación explosiva con landmine|Gira la cadera como en el drive o el revés.
    Leñador de arriba abajo en polea|Explosivo, de arriba a la cadera contraria.
    Leñador de abajo arriba en polea|De la cadera a por encima del hombro, con giro.
    Empuje landmine explosivo a un brazo|Desde la pierna y la cadera, como el remate.
    Puñetazo con landmine|Empuje rápido a un brazo girando la cadera.
    Jalón explosivo de pie con brazos estirados|Polea alta o banda: de arriba a los muslos, rápido.
    Leñador horizontal explosivo con banda|A la altura del pecho, la cadera primero.
    Remate en sombra con banda elástica|El gesto del remate con resistencia, rápido.`) },
  { re: /sprint|salida de reaccion|salida hacia atras|salida en caida/, ctx: "gym", pool: VX(`
    Sprint 5 m desde split-step|Split-step y sal explosivo.
    Sprint 10 m reactivo|Sal a la señal del compañero.
    Salida hacia atrás + giro y sprint|Como cuando te pasan un globo.
    Sprint en abanico 3 conos|Sal a cada cono y vuelve al centro.
    Salida de reacción a señal|Atento a la señal y sal.
    Salto lateral y sprint|Salto lateral, frena y sprint.
    Desplazamiento lateral + sprint|Dos pasos laterales y sprint.
    Salida en caída|Déjate caer adelante y arranca.
    Sprint 5-10-5|5 m, cambio, 10 m, cambio, 5 m.
    +Sprint 5 m desde sentado|Levántate y sal.
    +Sprint con cambio de dirección 90°|Frena bajo y sal.
    +Sprint tras recibir una bola|Reacciona y sal.
    +Sprint con trineo ligero|Empuje corto y explosivo.
    +Sprint en cuesta corta|5–10 m, recupera andando.
    +Sprint de espaldas 5 m|Pasos cortos y rápidos.`) },
  { re: /escalera|split-step \+|split step \+|desplazamiento|pasos cruzados|salida a (bola|pared)|test t|estrella de|atrapar pelota|red-fondo|juego de espejo|hexagono|cuatro esquinas|carioca|reaccion a colores|padel de sombra|caza de pelota|paso cruzado/, ctx: "gym", pool: VX(`
    Escalera de coordinación|Pies rápidos, mirada al frente.
    Split-step + reacción a señal|Split-step y sal hacia donde te indiquen.
    Desplazamientos en X por la pista|Red y fondo en diagonal.
    Pasos cruzados hacia atrás|Como para un globo.
    Desplazamiento lateral con banda|Banda en las rodillas, pasos cortos.
    Salida a bola tras pared|Gira y sal a buscar la bola.
    Test T de agilidad|Frontal, lateral y atrás.
    Estrella de 5 conos|Sal a cada cono y vuelve al centro.
    Atrapar pelota que cae|Suelta tu compañero, atrápala antes del segundo bote.
    Red-fondo con globo|Sube a la red y retrocede al globo.
    Juego de espejo|Copia los movimientos de tu compañero.
    Saltos en hexágono|Pies juntos, sal y vuelve al centro.
    Cuatro esquinas de la pista|Toca cada esquina y vuelve.
    Carioca|Cruza los pies por delante y por detrás.
    Reacción a colores|Sal al cono del color que digan.
    Salida a pared lateral|Sal a la pared y vuelve.
    Pádel de sombra|Golpes sin bola con desplazamiento real.
    Malabares con dos bolas|Coordinación ojo-mano: dos bolas en el aire.
    Botes alternos con la pala|Alterna cara y canto de la pala sin que caiga.
    Escalera + recepción de bola|Haz la escalera y atrapa la bola que te lanzan.
    +Desplazamiento lateral con globo|Mantén el globo en el aire.
    +Lucha de pies (tag de pies)|Toca los pies del compañero.
    +Saltos en cuadrado (números)|Salta al número que te digan.
    +Volea en sombra con desplazamiento|Gesto de volea y vuelve al centro.
    +Bandeja en sombra y retroceso|Pasos cruzados atrás y bandeja.
    +Agarrar la pelota de reacción|Bota irregular: atrápala.
    +Shuffle con cambio a la señal|Cambia de dirección al oír la señal.
    +Desplazamientos con conos de colores|Ve al color que te digan.`) },
  { re: /movilidad de cadera|gato-camello|perro boca abajo|postura del nino|mejor estiramiento|rotacion toracica|apertura (de pecho|toracica)|estiramiento de (flexor|isquios|pecho)|paloma|mariposa|torsion tumbado|saludo al sol/, ctx: "home", noProg: [], pool: VX(`
    Gato-camello|Columna de arriba abajo, respirando.
    Perro boca abajo|Talones hacia el suelo, espalda larga.
    Postura del niño|Respira hacia la espalda.
    El mejor estiramiento del mundo|Zancada, codo al suelo y giro.
    Rotación torácica en cuadrupedia|Mano en la nuca, abre el codo al techo.
    Apertura de pecho en pared|Brazo en la pared, gira el cuerpo.
    Movilidad de cadera 90/90|Cambia de lado sin manos si puedes.
    Estiramiento de flexor de cadera|Rodilla en el suelo, glúteo apretado.
    Estiramiento de isquios con banda|Pierna estirada, tira suave.
    Paloma (estiramiento de glúteo)|Respira y relaja.
    Mariposa sentado|Plantas juntas, rodillas al suelo.
    Torsión tumbado|Rodillas a un lado, hombros en el suelo.`) },
  { re: /marcha rapida|bici estatica|eliptica|caminar (rapido|en cuesta)|paseo a buen ritmo|paseo con cuestas|trote suave|remo ergometro o con banda/, ctx: "home", pool: VX(`
    Marcha rápida|Ritmo que te deje hablar con algo de esfuerzo.
    Bici estática con cambios de ritmo|1 min algo más rápido, 1 min suave.
    Caminar en cuesta o elíptica|Sube el ritmo poco a poco.
    Paseo con cuestas suaves|Brazos activos.
    Elíptica a ritmo constante|Respiración cómoda.
    Subir y bajar escaleras suave|Pisa entero cada escalón.
    Marcha con elevación de rodillas|Brazos coordinados.`) },
];
const FAM_NAMES = new Map(); // nombre → pista y vídeo para ejercicios nuevos
FAMILIES.forEach((f) => { f.more = f.pool.filter((x) => x.extra); f.pool = f.pool.filter((x) => !x.extra); });
FAMILIES.forEach((f) => [...f.pool, ...f.more].forEach((x) => FAM_NAMES.set(plain(x.n), x)));
function famOf(name, prog) {
  const n = plain(name), ctx = [3, 5].includes(prog) ? "home" : "gym";
  if (prog === 2 && /skierg|remo ergometro|wall ball|sled|burpee|^carrera|zancadas con saco|farmer|bici de aire|progresivos/.test(n)) return null; // estaciones HYROX: siempre igual
  if (prog === 8 && /farmer|yoke|atlas|piedra|saco|log |tronco|eje|neumatico|trineo|arrastre|viking|zercher|cuerda|sosten|pinch|kroc|carry/.test(n)) return null; // strongman: eventos e implementos siempre iguales
  if (prog === 5 && /suelo pelvico|respiracion|exhalacion|toques de talon|dead bug|bird dog|plancha/.test(n)) return null; // post parto: el core se progresa, no se cambia
  if (ctx === "gym" && /^(lenador de (arriba|abajo)|lenador horizontal explosivo|rotacion explosiva con landmine|empuje landmine explosivo|punetazo con landmine|jalon explosivo de pie|remate en sombra)/.test(n)) return FAMILIES.find((f) => f.re.test("slam")) || null;
  return FAMILIES.find((f) => (f.ctx === ctx || f.ctx === "any") && !(f.noProg || []).includes(prog) && f.re.test(n)) || null;
}
// Ejercicio de la semana w para la rutina V de una sesión. Devuelve el ejercicio [nombre, pista, unidad, vídeo].
// Pádel: el día de agilidad alterna. Semanas impares agilidad; semanas pares pliometría (idea del vídeo de Zeben)
const PX = (n, c, u, v) => [n, c, u, v || n];
const PLIO = [
  [PX("Cambios de pie sobre el cajón", "Cajón bajo: pisa arriba con un pie y cambia rápido, contacto corto.", "· 20 contactos", "cambios de pie sobre cajón pliometría"),
   PX("Saltos en zancada con barra ligera", "Barra con discos pequeños. Cambia de pierna en el aire y aterriza suave.", "· 6 por pierna", "saltos en zancada con barra"),
   PX("Salto desde sentadilla con barra ligera", "Peso ligero (20–30 % de tu sentadilla). Salta alto y amortigua.", "· 5 saltos", "salto con barra ligera squat jump"),
   PX("Gemelo con rebote en escalón con mancuernas", "De pie en el borde del escalón: rebotes cortos y elásticos.", "· 12 rebotes", "rebotes de gemelo en escalón"),
   PX("Salto lateral alrededor del cajón (skater)", "Salta de lado y frena en una pierna, como una salida a la pared.", "· 6 por lado", "skater jumps técnica"),
   PX("Salto horizontal y estabiliza", "Salta lejos con los dos pies y aguanta 2 s al caer.", "· 5 saltos", "broad jump estabiliza")],
  [PX("Saltos de tobillo (pogo jumps)", "Rodillas casi rectas, rebotes rápidos.", "· 15 saltos", "pogo jumps técnica"),
   PX("Split-step + salto lateral", "Split-step y salida lateral explosiva, como en pista.", "· 6 por lado", "split step salto lateral"),
   PX("Salto lateral a una pierna y estabiliza", "Aguanta 2 s al caer, rodilla alineada.", "· 5 por pierna", "salto lateral a una pierna estabiliza"),
   PX("Saltos en zancada con barra ligera", "Cambia de pierna en el aire.", "· 6 por pierna", "saltos en zancada con barra"),
   PX("Cambios de pie sobre el cajón", "Rápido y ligero.", "· 20 contactos", "cambios de pie sobre cajón pliometría"),
   PX("Salto 180° (giro en el aire)", "Gira en el aire y aterriza mirando atrás, estable.", "· 4 por lado", "salto 180 grados")],
  [PX("Salto vertical reactivo", "Contacto con el suelo lo más corto posible.", "· 6 saltos", "salto reactivo contacto corto"),
   PX("Salto desde sentadilla con barra ligera", "Salta alto y amortigua.", "· 5 saltos", "salto con barra ligera squat jump"),
   PX("Bounding lateral", "Zancadas saltadas de lado, empuja con la pierna de fuera.", "· 6 por lado", "bounding lateral"),
   PX("Gemelo con rebote en escalón con mancuernas", "Rebotes cortos.", "· 12 rebotes", "rebotes de gemelo en escalón"),
   PX("Saltos en hexágono", "Pies juntos, sal y vuelve al centro.", "· 2 vueltas", "saltos en hexágono"),
   PX("Split-step reactivo + sprint 3 m", "Sal a la señal de tu compañero.", "· 6 salidas", "split step reacción sprint")],
];
const PLIO_SETS = [["2 series", "3 series", "3 series", "2 series"], ["3 series", "3 series", "4 series", "2 series"],
                   ["3 series", "4 series", "4 series", "2 series"], ["4 series", "4 series", "5 series", "3 series"]];
function plioDay(d, w, level, phase) {
  const ex = PLIO[(w / 2 - 1) % 3];
  return { ...d, title: "Pliometría", swapKey: "plio", plio: true, ex: { A: ex, B: ex, C: ex },
    doseOv: `${PLIO_SETS[Math.min(3, level)][phase]} · RPE 7–8`, restOv: "60–90 s entre series",
    note: "Semana de pliometría: saltos de calidad, no de cansancio. Aterriza suave y en silencio, rodilla alineada con el pie. Si un salto sale lento o feo, para la serie." };
}
// Pádel: cada semana de agilidad con ejercicios distintos (la 1A es la rutina original)
function agilDay(d, w) {
  const k = (w - 1) / 2; if (k < 1) return d;
  const fam = (re) => FAMILIES.find((f) => f.ctx === "gym" && f.re.test(re))?.pool || [];
  const seen = new Set((d.ex.A || []).map((x) => plain(x[0])));
  const pool = [...fam("escalera"), ...fam("sprint")].filter((x, i, a) => !seen.has(plain(x.n)) && a.findIndex((y) => y.n === x.n) === i);
  const n = (d.ex.A || []).length || 6, ex = Array.from({ length: n }, (_, i) => pool[((k - 1) * n + i) % pool.length]).map((x) => [x.n, x.c, "", x.n]);
  return { ...d, swapKey: "agil" + k, plio: true, ex: { A: ex, B: ex, C: ex } };
}
// =====================================================================
//  HYROX: todas las sesiones con Parte 1 · Fuerza + Parte 2 · WOD, distintas cada semana.
//  La simulación aparece pocas veces y no siempre el mismo día.
// =====================================================================
const HX = (n, c, u) => [n, c, u, n];
const HX_STR = {
  pierna: { main: [["Sentadilla trasera", "Tronco firme, baja controlado."], ["Peso muerto rumano", "Cadera atrás, barra pegada."], ["Sentadilla frontal", "Codos altos: la posición del wall ball."], ["Peso muerto con trap bar", "Empuja el suelo."], ["Sentadilla búlgara", "Pie atrás en el banco."], ["Hip thrust con barra", "Pausa arriba."]],
            acc: [["Zancada caminando con mancuernas", "Pasos largos.", "por pierna"], ["Curl nórdico asistido", "Baja lento."], ["Elevación de gemelos a una pierna", "Sube alto, baja lento.", "por pierna"], ["Step-up al cajón con mancuernas", "Sin impulso.", "por pierna"], ["Press Pallof", "Core firme.", "por lado"], ["Copenhague en banco", "Cadera alta.", "por lado"]] },
  superior: { main: [["Press militar de pie", "Glúteo apretado."], ["Remo con barra", "Espalda firme."], ["Press banca", "Escápulas juntas."], ["Dominadas o jalón al pecho", "Pecho arriba."], ["Push press", "Impulso de piernas."], ["Remo Pendlay", "Desde el suelo."]],
              acc: [["Remo con mancuerna", "Codo a la cadera.", "por lado"], ["Face pull", "Codos altos."], ["Flexiones", "Cuerpo en bloque."], ["Hollow hold", "Lumbar pegada.", "· 30 s"], ["Farmer's carry", "Pasos cortos.", "· 40 m"], ["Curl martillo", "Agarre fuerte para el trineo."]] },
  completo: { main: [["Cargada colgante con mancuernas", "Explosiva, recibe en los hombros."], ["Thruster con barra", "Sentadilla y empuje en un gesto."], ["Peso muerto convencional", "Espalda neutra."], ["Zancada con barra", "Paso largo y estable.", "por pierna"], ["Sentadilla goblet con pausa", "2 s abajo."], ["Press de hombro a una mano", "El core no deja inclinarse.", "por lado"]],
              acc: [["Kettlebell swing", "Cadera explosiva."], ["Remo invertido", "Pecho a la barra."], ["Dead bug", "Lumbar pegada.", "por lado"], ["Zancadas con saco", "Saco en los hombros.", "· 20 m"], ["Rueda abdominal", "Sin arquear."], ["Elevación de gemelos de pie", "Sube alto."]] },
};
const HX_WOD = [
  { t: "WOD · AMRAP (todas las rondas que puedas)", rows: [HX("Carrera", "Ritmo de carrera HYROX.", "· 400 m"), HX("Wall balls", "Abajo hasta la sentadilla completa.", "· 15 reps"), HX("Burpee broad jump", "Salto largo tras cada burpee.", "· 8 reps"), HX("Empuje de trineo (o carry pesado)", "Brazos estirados, pasos cortos.", "· 20 m")] },
  { t: "WOD · Por rondas: carrera + estación", rows: [HX("Carrera", "Ritmo de carrera.", "· 800 m"), HX("Arrastre de trineo con cuerda (o remo)", "Mano sobre mano.", "· 20 m"), HX("Zancadas con saco", "Rodilla roza el suelo.", "· 20 m")] },
  { t: "WOD · EMOM (cada minuto un ejercicio, en orden)", rows: [HX("SkiErg", "Tira con todo el cuerpo.", "· 12 cal"), HX("Wall balls", "Respira arriba.", "· 12 reps"), HX("Farmer's carry", "Agarre fuerte.", "· 40 m"), HX("Burpee broad jump", "Ritmo constante.", "· 6 reps")] },
  { t: "WOD · Chipper por tiempo (de arriba abajo, una vez)", rows: [HX("Remo ergómetro", "Fuerte pero sostenible.", "· 500 m"), HX("Wall balls", "Divide en bloques.", "· 40 reps"), HX("Zancadas con saco", "Saco en los hombros.", "· 30 m"), HX("Burpee broad jump", "Sin parar.", "· 20 reps"), HX("SkiErg", "Termina fuerte.", "· 500 m")] },
  { t: "WOD · AMRAP (todas las rondas que puedas)", rows: [HX("Bici de aire o assault bike", "Fuerte.", "· 15 cal"), HX("Kettlebell swing", "Cadera explosiva.", "· 15 reps"), HX("Zancadas con saco", "Pasos largos.", "· 10 por pierna"), HX("Flexiones", "Pecho al suelo.", "· 10 reps")] },
  { t: "WOD · Por rondas: carrera + estación", rows: [HX("Carrera", "Ritmo de carrera.", "· 600 m"), HX("Farmer's carry", "Sin soltar.", "· 50 m"), HX("Wall balls", "Divide si hace falta.", "· 20 reps")] },
  { t: "WOD · Mini simulación HYROX", fijo: true, rows: [HX("4 rondas: carrera", "Ritmo de carrera HYROX.", "· 1 km"), HX("Ronda 1: SkiErg", "", "· 500 m"), HX("Ronda 2: empuje de trineo", "", "· 25 m"), HX("Ronda 3: arrastre de trineo", "", "· 25 m"), HX("Ronda 4: burpee broad jump", "", "· 40 m")] },
  { t: "WOD · AMRAP (todas las rondas que puedas)", rows: [HX("Carrera", "Ritmo cómodo.", "· 200 m"), HX("Thruster con mancuernas", "Fluido.", "· 10 reps"), HX("Farmer's carry", "Agarre.", "· 20 m"), HX("Burpees", "Constantes.", "· 8 reps")] },
  { t: "WOD · Intervalos de carrera comprometida", rows: [HX("Carrera", "Ritmo de carrera, constante.", "· 400 m"), HX("Wall balls", "Nada más terminar de correr.", "· 15 reps"), HX("Descanso", "Andando, recupera.", "· 60 s")] },
  { t: "WOD · EMOM (cada minuto un ejercicio, en orden)", rows: [HX("Remo ergómetro", "Fuerte.", "· 12 cal"), HX("Thruster con mancuernas", "Sentadilla y empuje.", "· 10 reps"), HX("Empuje de trineo (o carry pesado)", "Pasos cortos.", "· 15 m"), HX("Descanso", "Respira.", "· 1 min")] },
  { t: "WOD · Escalera de motor", rows: [HX("SkiErg", "Baja la distancia cada ronda: 300 / 250 / 200 m.", "· 300-250-200 m"), HX("Remo ergómetro", "Mismas distancias que el SkiErg.", "· 300-250-200 m"), HX("Burpee broad jump", "Después de cada ronda.", "· 10 reps")] },
  { t: "WOD · Simulación HYROX completa (iniciación: la mitad de cada estación)", fijo: true, rows: [HX("8 × carrera", "Entre cada estación.", "· 1 km"), HX("SkiErg · Empuje de trineo · Arrastre de trineo", "", "· 1000 m · 50 m · 50 m"), HX("Burpee broad jump · Remo", "", "· 80 m · 1000 m"), HX("Farmer's carry · Zancadas con saco · Wall balls", "", "· 200 m · 100 m · 100 reps")] },
];
const HX_MAIN = [["3×10 · RPE 6", "3×8 · RPE 7", "4×6 · RPE 7", "2×8 · RPE 6"], ["4×8 · RPE 7", "4×6 · RPE 8", "5×5 · RPE 8", "3×5 · RPE 7"],
                 ["4×6 · RPE 7", "5×5 · RPE 8", "5×4 · RPE 8", "3×4 · RPE 7"], ["5×5 · RPE 7", "5×4 · RPE 8", "5×3 · RPE 8–9", "3×3 · RPE 7"]];
const HX_ACC = ["3×12 · RPE 7", "3×10 · RPE 8", "3×10 · RPE 8", "2×10 · RPE 7"];
const HX_T = [[12, 15, 18, 12], [15, 18, 22, 15], [18, 22, 26, 18], [20, 25, 30, 20]];
function hyroxDay(d, w, level, phase, idx) {
  const type = ["pierna", "superior", "completo"][idx % 3], S = HX_STR[type], L = Math.min(3, level);
  const pick = (arr, k) => arr[(w + k) % arr.length];
  const m1 = pick(S.main, 0), m2 = pick(S.main, 3), a1 = pick(S.acc, idx), a2 = pick(S.acc, idx + 3);
  // WOD distinto cada semana y en cada día; la simulación completa solo en la fase específica
  let wi = ((w - 1) * 3 + idx) % (HX_WOD.length - 1);
  if (phase === 2 && idx === (w % 3) && w === 7) wi = HX_WOD.length - 1;
  const W = HX_WOD[wi];
  const ex = [["Parte 1 · Fuerza", "", "sec", ""], [m1[0], m1[1], m1[2] || "", m1[0]], [m2[0], m2[1], m2[2] || "", m2[0]],
              [a1[0], a1[1], a1[2] || "", a1[0]], [a2[0], a2[1], a2[2] || "", a2[0]], ["Parte 2 · " + W.t, W.fijo ? "fijo" : "", "sec", ""], ...W.rows];
  const dose = ["", HX_MAIN[L][phase], HX_MAIN[L][phase], HX_ACC[phase], HX_ACC[phase], `${HX_T[L][phase]} min · RPE ${["7", "8", "8–9", "6–7"][phase]}`, ...W.rows.map(() => "")].join("|");
  const names = { pierna: "Fuerza de pierna + WOD", superior: "Fuerza de tren superior + WOD", completo: "Fuerza de cuerpo entero + WOD" };
  return { ...d, title: names[type], swapKey: "hx" + idx, plio: true, ex: { A: ex, B: ex, C: ex }, doseOv: dose,
    restOv: "Fuerza: 2–3 min · WOD: sin pausa",
    note: "Parte 1: fuerza con buena técnica y descanso completo. Parte 2: el WOD a ritmo de competición. Iniciación: peso ligero y menos repeticiones si hace falta. Cada semana cambian los ejercicios y el WOD." };
}
function weekEx(d, w, V, i, e, prog, used) {
  if (planLap > 0 && !d.plio && e[2] !== "sec") {
    // Bloque 2, 3…: otras variantes del mismo tipo de ejercicio. Si el entrenador tocó el ejercicio del bloque 1
    // (cambio, nota o quitar), se mantiene el del bloque 1 para no perder su ajuste.
    const lap = planLap; planLap = 0; const r0 = weekEx(d, w, V, i, e, prog, new Set(used)); planLap = lap;
    const ms = curWho?.my_swaps || {}, k0 = swapKeyOf(r0[0]);
    if (ms[k0] || ms["~x:" + k0] || ms["~n:" + k0]) { used.add(plain(r0[0])); return r0; }
    if (prog === 8 && i < 3) return r0;
    if ((d.ex[V] || []).slice(0, i).some((x) => x[2] === "sec" && /^WOD/.test(x[0]))) return r0;
    const f = famOf(e[0], prog); if (!f) return r0;
    const ok = (x) => !(prog === 5 && x.no5) && !(prog === 1 && /salto.*cajon/.test(plain(x.n))) && !used.has(plain(x.n));
    const all = f.pool.filter(ok); if (!all.length) return r0;
    const pick = all[(w + i * 2 + d.key.length + lap * 5) % all.length];
    used.add(plain(pick.n));
    return [pick.n, pick.c || e[1], e[2], pick.n];
  }
  if (d.plio) return e;
  const base = ["A", "B", "C"];
  const same = (a, b) => (d.ex[a] || []).map((x) => plain(x[0])).join("|") === (d.ex[b] || []).map((x) => plain(x[0])).join("|");
  const dupC = V === "C" && same("C", "A"), dupB = V === "B" && same("B", "A");
  if (w <= 3 && !dupC && !dupB) return e;
  if (e[2] === "sec") return e;
  if (prog === 8 && i < 3) return e;
  if ((d.ex[V] || []).slice(0, i).some((x) => x[2] === "sec" && /^WOD/.test(x[0]))) return e;   // el WOD se queda tal cual   // strongman: los dos básicos pesados de cada día no cambian
  const f = famOf(e[0], prog); if (!f) return e;
  const ok = (x) => !(prog === 5 && x.no5) && !(prog === 1 && /salto.*cajon/.test(plain(x.n))) && !used.has(plain(x.n)); // pádel: sin saltos al cajón
  const names = (vs) => new Set(vs.flatMap((v) => (d.ex[v] || []).map((x) => plain(x[0]))));
  const allABC = names(base), near = names([V, "ABC"[(w + 1) % 3]]);   // esta rutina y la de la semana anterior
  let all = f.pool.filter((x) => ok(x) && !allABC.has(plain(x.n)));
  if (all.length < 5) all = f.pool.filter((x) => ok(x) && !near.has(plain(x.n)));
  if (!all.length) all = f.pool.filter((x) => ok(x) && plain(x.n) !== plain(e[0]));
  if (!all.length) return e;
  const pick = all[(w + i * 2 + d.key.length) % all.length];
  used.add(plain(pick.n));
  return [pick.n, pick.c || e[1], e[2], pick.n];
}

// =====================================================================
//  ISOMETRÍA: 2 ejercicios isométricos al final de cada sesión, en todos los programas.
//  Uno de tren inferior y otro de tren superior o core. Cambian cada semana.
// =====================================================================
const ISO = {
  gym: {
    low: VX(`
      Sentadilla isométrica en pared|Espalda en la pared, rodillas a 90°. Empuja el suelo.
      Sentadilla búlgara isométrica|Abajo del todo, rodilla de atrás a 2 dedos del suelo.
      Puente de glúteo isométrico a una pierna|Cadera alta y nivelada, glúteo apretado.
      Isometría de isquios en puente|Talones en un banco, cadera arriba, empuja con los talones.
      Copenhague isométrico|Rodilla en el banco, cadera alta y cuerpo en línea.
      Elevación de talones isométrica a una pierna|Arriba del todo, sin dejar caer el tobillo.
      Zancada isométrica con mancuernas|Abajo, tronco recto y peso repartido.
      Peso muerto isométrico a una pierna|Tronco paralelo al suelo, cadera nivelada.`),
    up: VX(`
      Plancha con toque de hombros lenta|Sin mover la cadera.
      Dominada isométrica arriba|Barbilla por encima de la barra. Si no puedes, con banda.
      Remo invertido isométrico|Pecho pegado a la barra, cuerpo recto.
      Flexión isométrica a mitad de recorrido|Codos a 90°, cuerpo en bloque.
      Press Pallof isométrico|Brazos estirados, no dejes que la polea te gire.
      Hollow hold|Zona lumbar pegada al suelo, brazos y piernas largos.
      Plancha lateral|Cuerpo en línea, cadera alta.
      Farmer's hold pesado|De pie, mancuernas pesadas, hombros atrás.`),
    padel: VX(`
      Rotación externa isométrica en pared|Codo a 90°, empuja la pared hacia fuera con el dorso de la mano.
      Agarre isométrico con la pala|Aprieta el mango de la pala al 70 %, muñeca recta.
      Posición de espera isométrica (split-step)|Piernas flexionadas, peso delante, como esperando el resto.
      Isometría de muñeca contra resistencia|Empuja la mano contra la otra hacia arriba, sin mover.`),
  },
  home: {
    low: VX(`
      Sentadilla isométrica en pared|Espalda en la pared, rodillas a 90° o más alto si cuesta.
      Puente de glúteo isométrico|Cadera arriba, glúteo apretado.
      Zancada isométrica|Abajo, tronco recto, apóyate en una silla si hace falta.
      Elevación de talones isométrica|Arriba del todo, apóyate en la pared.
      Isometría de aductores con balón|Tumbado, balón o cojín entre las rodillas, aprieta.
      Puente de glúteo isométrico a una pierna|Cadera nivelada.`),
    up: VX(`
      Plancha|De rodillas si hace falta, abdomen firme.
      Plancha lateral|De rodillas si hace falta.
      Flexión isométrica en la encimera|Pecho cerca del borde, cuerpo recto.
      Remo isométrico con banda|Codos atrás, junta las escápulas y aguanta.
      Superman isométrico|Brazos y piernas un poco arriba, mirada al suelo.
      Dead bug isométrico|Brazos y piernas arriba, zona lumbar pegada al suelo.`),
  },
  pp: { // post parto: suave y respirando
    low: VX(`
      Puente de glúteo isométrico con exhalación|Sube soltando el aire y aguanta respirando.
      Sentadilla isométrica en pared alta|Poca flexión de rodillas, espalda en la pared.
      Isometría de aductores con cojín|Aprieta suave el cojín entre las rodillas.
      Elevación de talones isométrica|Apoyada en la pared.`),
    up: VX(`
      Plancha lateral de rodillas|Cadera alta, respira.
      Flexión isométrica en la encimera|Cuerpo recto, sin abombar la tripa.
      Remo isométrico con banda|Junta las escápulas y aguanta.
      Bird dog isométrico|Brazo y pierna contrarios, aguanta respirando.`),
  },
};
const ISO_DOSE = { // por fase: [normal, post parto]
  0: ["3 × 20 s", "2 × 15–20 s"], 1: ["3 × 30 s", "2 × 20–30 s"], 2: ["4 × 30–40 s", "3 × 30 s"], 3: ["2 × 20 s", "2 × 20 s"],
};
// Pádel · día de Fuerza: 2 ejercicios explosivos cortos antes de la fuerza pesada (lo rápido, primero)
const ACTIV = [
  ["Salto vertical con contramovimiento", "Máxima altura, aterriza suave.", "3–4 saltos", "salto vertical contramovimiento"],
  ["Rotación explosiva con landmine", "Gira la cadera como en el drive o el revés.", "3–4 por lado", "landmine rotation explosiva"],
  ["Salto horizontal y estabiliza", "Lo más lejos posible y aguanta 2 s.", "3 saltos", "broad jump estabiliza"],
  ["Empuje landmine explosivo a un brazo", "Desde la pierna y la cadera, como el remate.", "3–4 por brazo", "landmine push press un brazo"],
  ["Skater jumps (salto lateral)", "Salta de lado y frena en una pierna.", "3 por lado", "skater jumps técnica"],
  ["Leñador de arriba abajo en polea", "Explosivo, de arriba a la cadera contraria. Como el slam, sin soltar.", "4 por lado", "leñador polea alta a baja explosivo"],
];
function activHTML(pz, w) {
  const a = ACTIV[(w * 2) % ACTIV.length], b = ACTIV[(w * 2 + 1) % ACTIV.length], used = new Set();
  const pw = prevWeekNo(w), prevL = pw && me.is_admin && curOther ? prevNames([ACTIV[(pw * 2) % ACTIV.length], ACTIV[(pw * 2 + 1) % ACTIV.length]].map((x, i) => personalEx({ ...pz, swaps: {} }, "activ", "A", 200 + i, [x[0], x[1], "", x[3]], new Set()))) : null;
  const rows = [a, b].map((x, i) => personalEx({ ...pz, swaps: {} }, "activ", "A", 200 + i, [x[0], x[1], "", x[3]], used)).filter(Boolean).map((r0) => swapRow(r0.e, r0.tag)).map(({ e, tag, orig, ms, dd }, i) => exFin(orig,
    `<div class="ex"><span class="n">${esc(e[0])}</span><span class="rx">${dd ? esc(dd) : `2–3 series <small class="muted" style="font:500 12px var(--body)">· ${esc([a, b][i][2])}</small>`}${sideTag(e[0], dd || [a, b][i][2], mySwapOf(curWho, orig))}</span><span class="cue">${tag ? `<b style="color:var(--ball-deep)">↻ ${esc(tag)}.</b> ` : ""}${esc(e[1])} Muy rápido y con descanso completo (1–2 min): calidad, no cansancio.</span>${prevLine(prevL, i, e[0])}${vid(e[3], e[0])}${swapCell(orig, ms)}</div>`)).join("");
  return rows ? `<div class="sec">Activación explosiva · antes de la fuerza</div>${rows}` : "";
}
// Pádel: ¿juega ese día? (lo que marcó en su semana; si no, los días de pádel de su ficha)
function padelOn(who, day) {
  if (day < 0) return false;
  const pad = who?.week_plan?.pad;
  return pad && Object.keys(pad).length ? String(day) in pad : (who?.padel_dows || []).includes(day);
}
// Día de fuerza sin partido: trote suave en zona 2 al terminar
const z2HTML = () => `<div class="sec">Trote suave · zona 2</div><div class="ex"><span class="n">Trote suave en zona 2</span><span class="rx">15–20 min</span><span class="cue">Ritmo en el que puedes hablar con frases completas (60–70 % de tu frecuencia cardiaca máxima). Si te falta el aire, baja el ritmo o camina. Hoy no tienes partido.</span></div>`;
let curWho = null, curOther = false;
// Cambio elegido por el atleta en una fila de isometría o activación
function swapRow(e, tag) {
  const ms = mySwapOf(curWho, e[0]);
  // El atleta no ve qué cambió el entrenador (para que no haya confusión); el entrenador sí
  const tA = curOther ? tag : /entrenador/i.test(tag || "") ? "" : tag;
  if (ms && !ms.n) return { e, tag: tA, orig: e[0], ms: !!ms.d, dd: ms.d || "" };   // solo series
  return ms ? { dd: ms.d || "", e: [ms.n, ms.c || "", e[2], ms.v || ms.n], tag: curOther ? `Cambiado por ti · antes: ${e[0]}` : "", orig: e[0], ms: true } : { e, tag: tA, orig: e[0], ms: false };
}
const swapCell = (orig, ms) => (curWho && me.is_admin && curOther ? coachTools(orig, ms) : "");
// Quitar un ejercicio o dejarle una nota (solo el entrenador, para cada atleta). Se guarda junto a los cambios de ejercicio.
const exGone = (o, who = curWho) => !!who?.my_swaps?.["~x:" + swapKeyOf(o)];
const exNoteOf = (o, who = curWho) => { const v = who?.my_swaps?.["~n:" + swapKeyOf(o)]; return typeof v === "string" ? v : ""; };
function coachTools(orig, ms, noSwap) {
  const gone = exGone(orig), note = exNoteOf(orig);
  return `<div class="ex-tools">${gone || noSwap ? "" : swapBtn(orig, ms)}${gone ? "" : `<button type="button" class="vid-edit" data-exnote="${esc(orig)}" aria-label="Nota para este ejercicio">📝 ${note ? "Editar nota" : "Nota"}</button>`}<button type="button" class="vid-edit" data-exdel="${esc(orig)}" aria-label="${gone ? "Volver a poner este ejercicio" : "Quitar este ejercicio"}">${gone ? "↺ Volver a ponerlo" : "🗑 Quitar"}</button></div>`;
}
function exFin(orig, html) {
  if (HIDE_EX(orig)) return "";
  const gone = exGone(orig), coach = me.is_admin && curOther;
  if (gone && !coach) return "";
  const note = exNoteOf(orig);
  let h = html;
  if (note && !gone) h = h.replace(/<\/div>$/, `<div class="ex-note">📝 <b>${coach ? "Tu nota" : "Nota de tu entrenador"}:</b> ${esc(note)}</div></div>`);
  if (gone) h = h.replace('<div class="ex">', '<div class="ex gone"><span class="gone-tag">Quitado de su plan · no lo ve</span>');
  return h;
}   // solo el entrenador, en el plan de un atleta
// Solo el entrenador: lo de la semana anterior en el mismo hueco (isometría y activación)
const prevWeekNo = (w) => w > 1 ? w - 1 : planLap > 0 ? 8 : 0;
const prevNames = (rs) => rs.map((r) => r ? (mySwapOf(curWho, r.e[0])?.n || r.e[0]) : null);
const prevLine = (L, i, name) => { const pv = L?.[i]; if (!pv) return ""; const rep = plain(pv) === plain(name); return `<span class="ex-prev${rep ? " rep" : ""}">↩ Semana pasada: ${esc(pv)}${rep ? " · se repite" : ""}</span>`; };
function isoHTML(pz, prog, d, w, phase, sessIdx, prep) {
  const set = prog === 5 ? ISO.pp : [3].includes(prog) ? ISO.home : ISO.gym;
  const listAt = (w) => { const pick = (pool, k) => pool[(w * 2 + sessIdx * 3 + k) % pool.length]; return [pick(set.low, 0), prog === 1 && (w + sessIdx) % 2 === 0 ? pick(set.padel, 0) : pick(set.up, 1)]; };
  const list = listAt(w), pw = prevWeekNo(w), prevL = pw && me.is_admin && curOther ? prevNames(listAt(pw).map((x, i) => personalEx({ ...pz, swaps: {} }, "iso", "A", 100 + i, [x.n, x.c, "", x.n], new Set()))) : null;
  const dose = prep ? (phase === 3 ? "2 × 30 s" : "2–3 × 30–45 s") : (ISO_DOSE[phase] || ISO_DOSE[0])[prog === 5 ? 1 : 0];
  const used = new Set();
  const rows = list.map((x, i) => personalEx({ ...pz, swaps: {} }, "iso", "A", 100 + i, [x.n, x.c, "", x.n], used)).filter(Boolean).map((r0) => swapRow(r0.e, r0.tag)).map(({ e, tag, orig, ms, dd }, i) => exFin(orig,
    `<div class="ex"><span class="n">${esc(e[0])}</span><span class="rx">${esc(dd || dose)}${sideTag(e[0], dd || dose, mySwapOf(curWho, orig))}</span><span class="cue">${tag ? `<b style="color:var(--ball-deep)">↻ ${esc(tag)}.</b> ` : ""}${esc(e[1])} ${prep ? "Al 60–70 % de tu fuerza, sin llegar al fallo. " : ""}Respira normal, sin aguantar el aire.</span>${prevLine(prevL, i, e[0])}${vid(e[3] + " isométrico", e[0] + " isométrico")}${swapCell(orig, ms)}</div>`)).join("");
  return rows ? `<div class="sec">${prep ? "Isometría de preparación · sin llegar al fallo, 1–2 min y empiezas" : "Isometría · al final de la sesión"}</div>${rows}` : "";
}
function i18nToday() { const d = new Date(); return "Hoy es " + DOW[todayDow()].toLowerCase() + ", " + d.getDate() + " de " + ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"][d.getMonth()]; }
// Días de la carrera extra: los días de descanso de su plan principal, lo más repartidos posible.
// Tirada larga mejor en fin de semana; series lejos de la tirada; rodaje en el hueco que quede.
function runDays(n, who0, mainP, mainProg) {
  const who = { ...who0, week_plan: effWP(who0, true) }, busy = new Set();
  const mine = Object.keys(who.week_plan.run || {}).map(Number).filter((v) => v >= 0 && v <= 6).sort((x, y) => x - y);
  const keysOrder = { 1: ["agil"], 2: ["explo", "agil"], 3: ["explo", "run_easy", "agil"] }[n] || ["agil"];
  if (mine.length >= n) return Object.fromEntries(keysOrder.map((k, i) => [k, mine[i]]));
  if (mainP && mainProg === (+who.program_id || 1)) sessionsFor(mainP, who).forEach((d) => { const v = dowOf(d, who === me ? undefined : (who.schedule || null)); if (v >= 0) busy.add(v); });
  else [0, 2, 4].forEach((v) => busy.add(v));   // sin datos: lunes, miércoles y viernes de musculación
  const ALL = [0, 1, 2, 3, 4, 5, 6], free0 = ALL.filter((v) => !busy.has(v)), free = free0.filter((v) => v !== 6).length ? free0.filter((v) => v !== 6) : free0;   // el domingo, descanso   // si no hay bastantes días libres, completa con los demás
  const dist = (a, b) => Math.min(Math.abs(a - b), 7 - Math.abs(a - b)), picked = [];
  const far = (opts0) => { const left = opts0.filter((v) => !picked.includes(v)), opts = left.length ? left : ALL.filter((v) => !picked.includes(v)); return opts.sort((a, b) => Math.min(...picked.map((p) => dist(b, p))) - Math.min(...picked.map((p) => dist(a, p))) || a - b)[0]; };
  // Patrón del entrenador: 2 días de físico y el siguiente, carrera (y así toda la semana)
  let cnt = 0; for (let v = 0; v < 7 && picked.length < n; v++) { if (busy.has(v)) cnt++; else if (cnt >= 2) { picked.push(v); cnt = 0; } }
  while (picked.length < n) picked.push(picked.length ? far(free) : ([5, 6].find((v) => free.includes(v)) ?? (free.length ? free[free.length - 1] : 5)));
  const days = picked.slice().sort((x, y) => x - y);
  return Object.fromEntries(keysOrder.map((k, i) => [k, days[i]]));
}
// "Mi plan" con pestañas: plan principal y carrera extra
const addonTried = new Set();
// Tus ejercicios personalizados (biblioteca del entrenador): salen en «Cambiar» para cualquier atleta
let CUSTOM_EX = [], cxState = 0;
function loadCustomEx() {
  if (cxState || !me?.is_admin) return; cxState = 1;
  q(sb.from("custom_ex").select("name,cue,video").order("name").limit(500)).then((r) => { CUSTOM_EX = (r || []).map((x) => ({ n: x.name, c: x.cue || "", v: x.video || "" })); cxState = 2; }).catch(() => { cxState = 2; });
}
function loadVids() {
  loadCustomEx();
  if (vidsState) return; vidsState = 1;
  q(sb.from("video_links").select("q,url").limit(2000))
    .then((r) => { (r || []).forEach((x) => (VIDS[x.q] = x.url)); vidsState = 2; if (Object.keys(VIDS).length && tab === "plan") renderPlan(); })
    .catch(() => { vidsState = 2; });
}
function renderPlan() {
  loadVids();
  const who0 = me?.is_admin && viewAs ? viewAs : me, ad = addonOf(who0);
  const bar = ad ? `<div class="chips" style="margin-top:18px"><button class="chip" data-addon="0" aria-pressed="${!addonView}">${esc(progName(who0.program_id))}</button><button class="chip" data-addon="1" aria-pressed="${addonView}">🏃 ${esc(progName(ad.prog))}</button></div>` : "";
  if (ad && !ADDON_P[ad.prog] && !addonTried.has(ad.prog)) { addonTried.add(ad.prog); loadProgram(ad.prog).then((d) => { if (d) { ADDON_P[ad.prog] = d; if (tab === "plan") renderPlan(); } }); }
  if (ad || !addonView) { addonView = false; renderPlanCore(); return; }
  const AP = ADDON_P[ad.prog];
  if (!AP) { $("#app").innerHTML = bar + `<p class="muted" style="margin-top:24px">Cargando tu plan de carrera…</p>`; loadProgram(ad.prog).then((d) => { if (d) ADDON_P[ad.prog] = d; else { addonView = false; toast("El plan de carrera no está en la base de datos"); } if (tab === "plan") renderPlan(); }); return; }
  const save = { P, planProg, me, viewAs, done, viewDone, viewKey };
  // Solo sesiones de carrera (la fuerza ya la hace en musculación): 1 = tirada larga; 2 = series + tirada; 3 = series + rodaje + tirada
  const keys = { 1: ["agil"], 2: ["explo", "agil"], 3: ["explo", "run_easy", "agil"] }[ad.n];
  const runSched = runDays(ad.n, who0, save.P, save.planProg);   // en sus días de descanso de musculación
  const rh = effWP(who0, true).run || {};
  const run = { ...who0, week_plan: null, runHours: rh, program_id: ad.prog, schedule: runSched, custom: { freq: ad.n === 3 ? 3 : ad.n } };
  const AP2 = { ...AP, freq: { ...AP.freq, 3: keys } };
  try {
    P = AP2; planProg = ad.prog; done = {}; viewDone = {}; viewKey = (who0 === me ? "me" : who0.id + "|" + ad.prog); addonRender = true;
    if (who0 === me) me = run; else viewAs = run;
    renderPlanCore();
  } finally { ({ P, planProg, me, viewAs, done, viewDone, viewKey } = save); addonRender = false; }
  $("#app").insertAdjacentHTML("afterbegin", bar + `<div class="banner" style="margin-top:12px">🏃 <b>Carrera extra</b>: ${ad.n} ${ad.n > 1 ? "sesiones" : "sesión"} de carrera a la semana, además de tu plan de ${esc(progName(who0.program_id))}. Van en tus días de descanso de musculación. Las sesiones de carrera no hace falta marcarlas.</div>`);
}
function renderPlanCore() {
  const who = me.is_admin && viewAs ? viewAs : me, other = who !== me; curWho = who; curOther = other;
  if (other && planProg !== (PROGRAMS[who.program_id] ? who.program_id : 1)) {
    const id = PROGRAMS[who.program_id] ? who.program_id : 1;
    $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando el plan de ${esc(who.name)}…</p>`;
    loadProgram(id).then((d) => { if (!d) { viewAs = null; toast("Ese programa todavía no existe en la base de datos"); } else { planProg = id; P = d; } renderTabs(); if (tab === "plan") renderPlan(); });
    return;
  }
  if (!P) { $("#app").innerHTML = lockedCard(); return; }
  const D0 = other ? viewDone : done, sch = other ? (who.schedule || null) : undefined;
  let D = D0;
  const k0 = other ? who.id + "|" + planProg : "me";
  if (k0 !== viewKey && !addonRender) { viewKey = k0; week = autoWeek(who, D); selDow = todayDow(); }
  const dowOf = (d) => dowOfS(d, sch);
  const LV = P.levels; let level = Math.max(0, LV.indexOf(who.level));
  const VAR = (w) => "ABC"[(w - 1) % 3];
  // Solo el entrenador: qué le tocó en cada hueco de esta sesión la semana anterior (para no repetir)
  const prevSession = (d) => {
    let pw = week - 1, lap = planLap; if (pw < 1) { if (lap > 0) { pw = 8; lap--; } else return null; }
    const V = VAR(pw), arr = d.ex?.[V]; if (!arr) return null;
    const sv = planLap; planLap = lap;
    try { const u = new Set(), uw = new Set(); return arr.map((e0, i) => { const r = personalEx(pz, d.swapKey || d.key, V, i, weekEx(d, pw, V, i, e0, planProg, uw), u); if (!r || r.e[2] === "sec") return null; const ms = mySwapOf(who, r.e[0]); return ms?.n || r.e[0]; }); }
    catch (_) { return null; } finally { planLap = sv; }
  };
  // El de la semana pasada con el mismo movimiento (misma familia); si era el mismo ejercicio, «se repite»
  const prevMatch = (list, name, i) => {
    if (!list || !list.length) return null; const L = list.filter(Boolean), n = plain(name);
    if (list.run) { const pv = list[i]; return pv && plain(pv) !== n ? pv : null; }   // carrera: solo si cambió
    const f = famOf(name, planProg);
    if (L.some((x) => plain(x) === n)) return name;
    if (f) { const m = L.find((x) => famOf(x, planProg) === f); if (m) return m; }
    const pr = EQ_PROBE.find(([re]) => re.test(n)); if (pr) { const m = L.find((x) => { const q = EQ_PROBE.find(([re]) => re.test(plain(x))); return q && q[1] === pr[1]; }); if (m) return m; }
    return list[i] || L[Math.min(i, L.length - 1)] || null;   // sin uno del mismo movimiento: el del mismo hueco
  };
  const phaseOf = (w) => P.phases.findIndex((p) => p.weeks.includes(w));
  week = Math.min(8, Math.max(1, +week || 1));
  if (!me.is_admin) week = autoWeek(who, D0);   // el atleta solo entra en su semana
  const p = phaseOf(week);
  const WS = P.warmSecs || ["1 · Foam roller", "2 · Movilidad de tobillo (dorsiflexión)", (P.ankle?.length ? 3 : 2) + " · Movilidad y activación"];
  const row = (w) => `<div class="ex"><span class="n">${esc(w[0])}</span><span class="rx" style="font-size:16px">${esc(w[1])}${sideTag(w[0], w[1])}</span>${w[3] ? `<span class="cue">${esc(w[3])}</span>` : ""}${vid(w[2], w[0])}</div>`;
  const curW = autoWeek(who, D0), nextW = (curW % 8) + 1, prevW = curW === 1 ? 8 : curW - 1;
  wkOff = !(me.is_admin && other) ? 0 : week === nextW && nextW !== curW ? 1 : week === prevW && prevW !== curW ? -1 : 0;   // el atleta solo ve su semana   // el panel «Tu semana» sigue a la semana del plan que miras
  const lap0 = calLap(who); planLap = lap0 == null ? 0 : Math.max(0, lap0 + (wkOff === 1 && nextW < curW ? 1 : wkOff === -1 && prevW > curW ? -1 : 0));
  if (wkOff === 1 && nextW < curW) D = Object.fromEntries(Object.entries(D0).filter(([k]) => !k.startsWith(nextW + "-")));   // la que viene empieza vuelta nueva: sin marcas viejas
  if (wkOff === -1 && prevW > curW) { D = { ...D0 }; (STALE[who.id] || new Set()).forEach((k) => { if (k.startsWith(prevW + "-")) D[k] = true; }); }   // la pasada era de la vuelta anterior
  const whoW = { ...who, week_plan: week === curW ? effWP(who, true) : wkOff ? effWP(who, true, wkOff) : effWP(who, false) };
  let SD = sessionsFor(P, whoW, week);
  if (addonOf(who) && !addonRender) SD = SD.concat(runSessions(whoW, week, level, p));
  // El entrenador eligió qué sesión va cada día (semana normal): se coloca ahí y la que había ese día pasa a su hueco
  const pick = whoW.week_plan?.cpick || {};
  if (!(whoW.week_plan?.comp || []).length && Object.keys(pick).length && !addonRender) {
    SD = SD.map((x) => ({ ...x }));
    const day0 = new Map(SD.map((x) => [x, dowOf(x, other ? (who.schedule || null) : undefined)])), used = new Set(), out = [];
    const picks = Object.entries(pick).map(([d, k0]) => [+d, k0]).filter(([, k0]) => !k0.startsWith("_")).sort((a, b) => a[0] - b[0]);
    const pDays = new Set(picks.map(([d]) => d));
    picks.forEach(([d, k0]) => {
      const [k, force] = k0.split("~");   // pádel: «agil~plio» o «agil~agil» fuerza pliometría o agilidad esa semana
      let x = SD.find((y) => y.key === k && !used.has(y) && day0.get(y) === d) || SD.find((y) => y.key === k && !used.has(y));
      if (x) used.add(x);
      else {   // no está en su semana o ya se usó otro día: se añade (p. ej. pierna dos días)
        const b0 = P.days.find((y) => y.key === k); if (!b0) return;
        x = { ...b0, ...(out.some((y) => y.key === k) || SD.some((y) => y.key === k) ? { dkey: `${k}_${d}` } : {}), title: String(b0.title || "").replace(/^Día \d+\s*·\s*/i, "") };
      }
      out.push({ ...x, fixDay: d, when: DOW[d], hora: whoW.week_plan?.fis?.[d] || x.hora, picked: day0.get(x) !== d, ...(force ? { force } : {}) });   // movida: sus checks empiezan de cero en el día nuevo
    });
    // Las que no eligió: se quedan en su día; si ese día lo ocupó otra, pasan a un día de entreno libre (si no hay, ese día se cambia)
    const rest = SD.filter((y) => !used.has(y)), taken = new Set([...pDays, ...rest.map((y) => day0.get(y)).filter((v) => v >= 0 && !pDays.has(v))]);
    const free = daysOf(whoW.week_plan?.fis).filter((v) => !taken.has(v));
    rest.forEach((y) => { const v = day0.get(y); if (!pDays.has(v)) return out.push(y); const f = free.shift(); if (f != null) out.push({ ...y, fixDay: f, when: DOW[f], hora: whoW.week_plan?.fis?.[f] || y.hora, picked: true }); });
    SD = out;
  }
  const byDow = SD.map((d) => dowOf(d));
  const planned = byDow.some((x) => x >= 0);
  const todaySess = SD.filter((d, i) => byDow[i] === selDow);
  const visibleDays = (!planned || showAllDays ? SD : todaySess).slice().sort((x, y) => (dowOf(x) < 0 ? 9 : dowOf(x)) - (dowOf(y) < 0 ? 9 : dowOf(y)));
  const shortName = (d) => String(d.title || "").split("·").pop().trim();
  const dowPick = planned ? `<div class="weeks" style="grid-template-columns:repeat(7,minmax(0,1fr))">${DOW_SHORT.map((n, i) => {
      const ds = SD.filter((d, j) => byDow[j] === i);
      const ok = ds.length && ds.every((d) => D[`${week}-${d.key}`]);
      const ckSrc = other ? (who.ex_checks || {}) : { ...(me.ex_checks || {}), ...CK }, part = !ok && ds.some((d) => { const b = `${who.id}|${planProg}|${week}|${d.key}${d.picked ? "@" + d.fixDay : ""}|`; return Object.keys(ckSrc).some((k) => k.startsWith(b)); });
      return `<button class="wk" data-dow="${i}" aria-pressed="${!showAllDays && i === selDow}" aria-label="${DOW[i]}${ds.length ? ": " + esc(ds.map(shortName).join(", ")) : ": descanso"}">${n}<small>${ds.length ? (ok ? "✓ hecho" : part ? "a medias" : "entreno") : "libre"}</small></button>`; }).join("")}</div>
    <div class="row" style="margin-top:8px;justify-content:space-between"><span class="muted" style="font-size:13px">${i18nToday()}</span><button class="btn ghost sm" data-alldays="1">${showAllDays ? "Ver solo un día" : "Ver toda la semana"}</button></div>` : "";
  const restCard = planned && !showAllDays && !todaySess.length ? `<div class="panel"><h3>${selDow === todayDow() ? "Hoy" : DOW[selDow]} toca descanso</h3>
    <p class="muted" style="font-size:14px;margin:6px 0 0">Recuperar también es entrenar. Si te apetece moverte, da un paseo de 20–30 minutos o haz la movilidad del calentamiento.</p>
    <p style="font-size:14px;margin:8px 0 0">Tus sesiones de la semana: <b>${SD.map((d, i) => byDow[i] >= 0 ? `${DOW[byDow[i]]} (${esc(shortName(d))})` : "").filter(Boolean).join(", ")}</b>.</p></div>` : "";
  const pz = personalFor(who, planProg);
  const runKey = planProg === 4 && !addonOf(who) ? (SD.slice().sort((x, y) => (dowOf(x) < 0 ? 9 : dowOf(x)) - (dowOf(y) < 0 ? 9 : dowOf(y)))[2]?.key) : null;
  let anyPct = false;
  const dayCard = (d) => {
    if (planProg === 1 && d.matchSub) {
      const ab = P.days.find((x) => x.key === "agil");
      if (ab && P.dose?.agil) {
        const lite = agilDay(ab, week % 2 === 0 ? Math.max(1, week - 1) : week);
        d = { ...lite, key: d.key, schedKey: d.schedKey, when: d.when, fixDay: d.fixDay, fisDay: d.fisDay, hora: d.hora, matchSub: d.matchSub,
          title: "Agilidad y coordinación suave", doseOv: P.dose.agil[level][p], restOv: P.rest.agil[p],
          note: "Hoy toca agilidad suave en lugar de explosividad: así llegas fresco a tu partido intenso. Movimientos rápidos pero sin cansarte; si notas las piernas cargadas, haz solo la mitad." };
      }
    } else if (planProg === 1 && d.key === "agil" && d.toExplo && P.days.find((x) => x.key === "explo") && P.dose?.explo) {
      const eb = P.days.find((x) => x.key === "explo");
      d = { ...eb, key: d.key, swapKey: "explo", schedKey: d.schedKey, when: d.when, fixDay: d.fixDay, fisDay: d.fisDay, hora: d.hora, toExplo: d.toExplo,
        title: String(eb.title || "").replace(/^Día \d+\s*·\s*/i, ""), doseOv: P.dose.explo[level][p], restOv: P.rest.explo[p], note: eb.note };
    } else if (planProg === 1 && d.key === "agil") d = (d.force ? d.force === "plio" : week % 2 === 0) ? plioDay(d, week, level, p) : agilDay(d, week);
    if (planProg === 2) d = hyroxDay(d, week, level, p, Math.max(0, SD.findIndex((x) => x.key === d.key)));
    if (((planProg === 6 || planProg === 7) && d.key === "agil") || (d.isRun && d.key === "run_agil")) d = runTestDay(d, week, level, d.isRun ? (addonOf(who)?.prog === 7 ? 10 : 5) : planProg === 7 ? 10 : 5);
    const doseParts = String(d.doseOv || P.dose[d.key][level][p]).split("|");
    const doseAt = (i) => personalDose(pz, doseParts[Math.min(i, doseParts.length - 1)]);
    const k = `${week}-${d.dkey || d.key}`; const isDone = !!D[k]; const ldList = [];
    return `<article class="day"${addonRender && other ? "" : ` data-ck="${esc(`${who.id}|${planProg}|${week}|${d.key}${d.picked ? "@" + d.fixDay : ""}`)}"${other ? ` data-ckro="${esc(who.name.split(" ")[0])}"` : ""}`} style="--c:var(${/^--f-(fuerza|explo|agil)$/.test(d.c) ? d.c : ["--f-fuerza", "--f-explo", "--f-agil"][SD.findIndex((x) => x.key === d.key) % 3]})">
      <div class="day-head"><div><div class="label">${esc(dowOf(d) >= 0 ? DOW[dowOf(d)] : d.when)}${d.hora && dowOf(d) === d.fisDay ? ` · ${esc(d.hora)} h` : who.runHours?.[dowOf(d)] ? ` · ${esc(who.runHours[dowOf(d)])} h` : ""}</div><h3>${esc(d.title)} · ${VAR(week)}</h3></div>
      <button type="button" class="dose dose-btn" data-timer-rest="${esc(d.restOv || P.rest[d.key][p])}" aria-label="Abrir el reloj con este descanso">Descanso<br>${esc(d.restOv || P.rest[d.key][p])}<span class="dose-clock">⏱ Reloj</span></button></div>
      ${d.matchSub ? `<div class="banner" style="margin:10px 16px 0;border-left:4px solid var(--ball)"><b>Partido intenso ${d.matchSub}.</b> Hoy no toca explosividad: la cambiamos por agilidad y coordinación suave para que llegues fresco.</div>` : ""}
      ${d.toExplo ? `<div class="banner" style="margin:10px 16px 0;border-left:4px solid var(--ball)"><b>Hoy toca explosividad en lugar de pliometría.</b> El ${esc(d.toExplo.toLowerCase())} la cambiamos por agilidad suave por tu partido intenso; así esta semana no te quedas sin ella.</div>` : ""}
      ${d.matchWarn ? `<div class="banner" style="margin:10px 16px 0;border-left:4px solid var(--danger)"><b>Partido intenso ${d.matchWarn}.</b> Haz esta sesión suave: quita 1 serie a cada ejercicio y no llegues al fallo.</div>` : d.moved ? `<div class="banner" style="margin:10px 16px 0">Sesión cambiada de día para que llegues fresco a tu partido intenso.</div>` : ""}
      ${planProg === 1 ? isoHTML(pz, planProg, d, week, p, SD.findIndex((x) => x.key === d.key), true) : ""}
      ${planProg === 1 && d.key === "fuerza" ? activHTML(pz, week) + `<div class="sec">Fuerza</div>` : ""}
      ${((prevEx) => ((u, uw) => d.ex[VAR(week)].map((e0, i) => { const r = personalEx(pz, d.swapKey || d.key, VAR(week), i, weekEx(d, week, VAR(week), i, e0, planProg, uw), u); return r && { ...r, i }; }))(new Set(), new Set()).filter(Boolean).map(({ e: e1, tag: t1, i }, ix, arr) => { let [main, extra] = doseAt(i);
        const nO = arr.slice(0, ix + 1).filter((x) => plain(x.e[0]) === plain(e1[0])).length, ok = nO > 1 ? `${e1[0]} (${nO}.º)` : e1[0];   // 2.º igual en la sesión: clave aparte
        const ms = e1[2] !== "sec" ? mySwapOf(who, ok) : null;
        if (ms?.d) { main = ms.d; extra = ""; }   // series y cantidad que puso el entrenador al cambiarlo
        const e = ms?.n ? [ms.n, ms.c || "", e1[2], ms.v || ms.n] : e1, tag = ms?.n ? (other ? `Cambiado por ti · antes: ${e1[0]}` : "") : other ? t1 : /entrenador/i.test(t1 || "") ? "" : t1;   // el atleta no ve lo que cambió el entrenador
        if (e[2] === "sec") return `<div class="sec">${esc(e[0])}${main && e[1] !== "fijo" ? ` · ${esc(main)}` : ""}${extra ? ` · ${esc(extra)}` : ""}</div>`;   // cabecera de parte (Fuerza / WOD)
        const pc = pctFor(e[0], main, extra, p); if (pc) anyPct = true; if (loadable(e[0], main) && !exGone(ok)) ldList.push([e[0], main]); return exFin(ok, `<div class="ex"><span class="n">${esc(e[0])}</span><span class="rx">${esc(main)}${pc ? ` <span class="pct">${pc} %</span>` : ""}${sideTag(e[0], main + " " + (extra || ""), mySwapOf(curWho, ok))}${e[2] && !mySwapOf(curWho, ok)?.s && !mySwapOf(curWho, ok)?.d ? ` <small class="muted" style="font:500 12px var(--body)">${esc(e[2])}</small>` : ""}</span><span class="cue">${tag ? `<b style="color:var(--ball-deep)">↻ ${esc(tag)}.</b> ` : ""}${esc(e[1])}${extra ? ` · ${esc(extra)}` : ""}</span>${((pv) => pv ? `<span class="ex-prev${plain(pv) === plain(e[0]) ? " rep" : ""}">↩ Semana pasada: ${esc(pv)}${plain(pv) === plain(e[0]) ? " · se repite" : ""}</span>` : "")(prevMatch(prevEx, e[0], i))}${vid(e[3], e[0])}${me.is_admin && other ? coachTools(ok, !!ms) : ""}</div>`); }).join(""))(me.is_admin && other ? Object.assign(prevSession(d) || [], { run: !!(addonRender || d.isRun || d.key === runKey) }) : null)}
      ${planProg === 1 ? "" : isoHTML(pz, planProg, d, week, p, SD.findIndex((x) => x.key === d.key))}
      ${d.isRun ? "" : d.key === runKey ? runHTML(pz, p, level) : [6, 7].includes(planProg) ? "" : finisherHTML(pz)}
      ${planProg === 1 && d.key === "fuerza" && !padelOn(whoW, dowOf(d)) ? z2HTML() : ""}
      ${!addonRender && !d.isRun && !(me.is_admin && !other) ? loadBoxHTML(ldList, who, k, other) : ""}
      <div class="note">${esc(d.note)}</div>
      <div class="done-row">${addonRender ? `<span class="pill">🏃 Sesión de carrera</span>` : other ? `<span class="pill ${isDone ? "" : "off"}">${isDone ? "✓ Hecha por " + esc(who.name.split(" ")[0]) : "Aún sin hacer"}</span>` : `<button class="btn ${isDone ? "ok" : ""}" data-done="${week}|${d.dkey || d.key}" aria-pressed="${isDone}">${isDone ? "✓ Sesión completada" : "Marcar sesión como hecha"}</button>`}</div></article>`;
  };
  const days = visibleDays.map(dayCard).join("");
  const wpC = effWP(who, true, wkOff), compOn = (week === curW || wkOff !== 0) && !addonRender && (wpC.comp || []).length > 0;
  const progCard = (key0, dow) => { const [key, force] = String(key0).split("~"), b0 = SD.find((x) => x.key === key) || P.days.find((x) => x.key === key); return b0 ? dayCard({ ...b0, fixDay: dow, when: DOW[dow], hora: wpC.fis?.[dow] || b0.hora, matchSub: false, matchWarn: false, moved: false, picked: true, ...(force ? { force } : {}) }) : ""; };
  const daysOut = compOn ? compWeekHTML(who, other, wpC, week, row, progCard) : days;
  const lastA = me.is_admin && !other ? lastViewed : null;
  const progPick = me.is_admin && !other ? `<div class="chips" style="margin-top:10px">${Object.entries(PROGRAMS).map(([id, n]) => `<button class="chip" data-plan-prog="${id}" aria-pressed="${+id === planProg}">${esc(n)}</button>`).join("")}</div>${lastA ? `<button class="btn ghost sm" style="margin-top:10px" data-plan-ath="${esc(lastA.id)}">Ver el plan de ${esc(lastA.name)}</button>` : ""}` : "";
  $("#app").innerHTML = `
    ${other ? `<div class="banner" style="margin-top:18px;border-left:4px solid var(--ball)"><b>Estás viendo el plan de ${esc(who.name)}</b>, tal como lo ve en su móvil: su programa, sus días y sus adaptaciones.<div class="row" style="margin-top:10px;gap:8px"><button class="btn sm" data-plan-general="1">Ver planes generales</button><button class="btn ghost sm" data-ficha="${esc(who.id)}">Ficha de ${esc(who.name.split(" ")[0])}</button></div></div>` : ""}
    ${other && lap0 != null && curW === 8 ? `<div class="banner" style="margin-top:12px;border-left:4px solid var(--danger)">🔄 <b>Esta semana termina su bloque ${lap0 + 1}.</b> Antes del lunes revisa su nivel, su objetivo y el ajuste de series en su ficha: el lunes empieza el <b>bloque ${lap0 + 2}</b>, con ejercicios renovados.<div class="row" style="margin-top:10px"><button class="btn sm" data-ficha="${esc(who.id)}">Revisar su ficha</button></div></div>` : ""}
    <h2>${other ? "Su programa" : "Tu programa"}</h2>
    <div class="phase"><b>${esc(P.name || progName(planProg))}</b><div class="muted" style="font-size:14px">${me.is_admin && !other ? "Planes generales: elige el programa que quieras ver." : `Plan a largo plazo en bloques de 8 semanas que se van renovando · ${SD.length} ${SD.length === 1 ? "sesión" : "sesiones"} por semana.`}</div>${progPick}</div>
    ${(me.is_admin && !other) || addonRender ? "" : myWeekPanel(who, other, curW)}
    <h2>Semana del plan</h2>
    <p class="muted" style="font-size:13px;margin:-4px 0 0">A = primer mes · B = segundo mes</p>
    <div class="weeks">${Array.from({ length: 8 }, (_, i) => { const w = i + 1; return `<button class="wk" aria-pressed="${w === week}" data-w="${w}" ${!me.is_admin && w !== week ? `disabled style="opacity:.4" aria-label="Semana ${wkLabel(w)}: aún no disponible"` : `aria-label="Semana ${wkLabel(w)}"`}>${wkLabel(w)}<small>${((sw) => `${sw.filter((d) => D[w + "-" + d.key]).length}/${sw.length}`)(sessionsFor(P, who, w))}</small></button>`; }).join("")}</div>
    ${me.is_admin && other && !addonRender ? `<div class="row" style="margin-top:8px"><button class="btn sm ghost" data-wkclear="${week}">🧹 Quitar lo marcado en la semana ${wkLabel(week)}</button></div>` : ""}
    <div class="phase"><div class="label">${lap0 != null ? `Bloque ${planLap + 1} · ` : ""}Semana ${wkLabel(week)} · ${esc(LV[level])}</div><b>${esc(P.phases[p].name)} · ${esc(P.variants?.[VAR(week)] || "Rutina " + VAR(week))}</b><div class="muted" style="font-size:14px">${esc(P.phases[p].txt)}</div>${anyPct ? `<div style="font-size:13px;margin-top:8px"><span class="pct">% </span> Carga en % de tu máximo (1RM): el peso que podrías levantar 1 sola vez. Si no lo sabes, elige un peso con el que te sobren las repeticiones que marca el RPE/RIR.</div>` : ""}</div>
    ${pz.notes.length ? `<div class="panel" style="margin-top:14px"><h3>Plan adaptado a ti</h3><ul style="margin:8px 0 0;padding-left:18px;font-size:14px">${pz.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
    ${planned && !compOn ? `<h2>Día</h2>${dowPick}` : ""}
    ${compOn ? "" : restCard}
    ${visibleDays.length || compOn ? `<h2>Calentamiento</h2>
    <div class="day" style="--c:var(--ball-deep)">
      <div class="day-head"><div><div class="label">Antes de cada sesión · ${P.ankle?.length ? "15–20" : "10–15"} min</div><h3>${esc(P.warmTitle || "Foam roller + movilidad")}</h3></div><div class="dose">Ritmo<br>lento</div></div>
      ${((wr) => `${P.warm?.length ? `<div class="sec">${esc(WS[0])}</div>${me.is_admin && other && prevWeekNo(week) ? `<div class="ex"><span class="ex-prev">↩ Semana pasada: el mismo calentamiento (es fijo cada semana; cámbialo con «Cambiar» si quieres variarlo)</span></div>` : ""}${P.warm.map(wr).join("")}` : ""}${P.ankle?.length ? `<div class="sec">${esc(WS[1])}</div>${P.ankle.map(wr).join("")}` : ""}${P.mov?.length ? `<div class="sec">${esc(WS[2])}</div>${P.mov.map(wr).join("")}` : ""}`)(coachExRow(row, who, other))}
      <div class="note">${esc(P.warmNote || "Rueda despacio (unos 2–3 cm por segundo) y para 10–20 s en los puntos cargados. Evita rodar sobre articulaciones y zona lumbar. Un tobillo con buena dorsiflexión frena mejor en las salidas laterales y protege rodilla y tendón de Aquiles. Deja al menos 48 h entre la sesión de explosividad y un partido de competición.")}</div>
    </div>
    ${runGoalHTML(who, week, level)}
    <h2>${compOn ? "Semana de competición" : showAllDays || !planned ? "Sesiones" : "Tu sesión"}</h2>${daysOut}` : ""}${hasComp() ? `<div class="banner" style="margin-top:18px">¿Semana de partidos o día de competición? Lo tienes en la pestaña <button class="linkbtn" data-tab="competicion">Competición</button>.</div>` : ""}
    <h2>${planProg === 1 ? "Tu nivel" : "Tu experiencia"}</h2>
    <div class="phase"><b>${esc(planProg === 1 ? LV[level] : LEVEL_TEXT[LV[level]] || LV[level])}</b><div class="muted" style="font-size:14px">${me.is_admin ? "Como entrenador puedes cambiarlo en Perfil para ver otros niveles." : "Si crees que no es el tuyo, cámbialo en Perfil o coméntalo con Zeben."}</div></div>`;
  exChecks();
}

// Pestaña Competición: semana de competición y día de partido, aparte del plan diario
function renderCompetition() {
  if (!P) { $("#app").innerHTML = lockedCard(); return; }
  const progPick = me.is_admin ? `<div class="chips" style="margin-top:14px">${Object.entries(PROGRAMS).map(([id, n]) => `<button class="chip" data-comp-prog="${id}" aria-pressed="${+id === planProg}">${esc(n)}</button>`).join("")}</div>` : "";
  const body = competitionHTML(niRow(exRow, planProg)) + matchdayHTML(niRow(exRow, planProg));
  $("#app").innerHTML = `${progPick}${body || `<div class="empty" style="margin-top:24px"><b>Este programa no tiene sesiones de competición.</b>${me.is_admin ? "<br>Puedes crearlas en Editar plan." : ""}</div>`}`;
}

// Sesiones para semanas de competición
function competitionHTML(row) {
  const c = P && P.competition; if (!c || !Array.isArray(c.sessions)) return "";
  return `<h2>${esc(c.title)}</h2><div class="phase"><div class="muted" style="font-size:14px">${esc(c.intro)}</div></div>` +
    c.sessions.map((s) => `<article class="day" style="--c:var(--f-fuerza)">
      <div class="day-head"><div><div class="label">${esc(s.label)}</div><h3>${esc(s.title)}</h3></div><div class="dose">Semana de<br>partidos</div></div>
      ${(s.blocks || []).map((b) => `<div class="sec">${esc(b.sec)}</div>${(b.rows || []).map(row).join("")}`).join("")}
      ${s.note ? `<div class="note">${esc(s.note)}</div>` : ""}</article>`).join("");
}

// Sesión extra para el día de partido (no cuenta en las 24 sesiones del plan)
function matchdayHTML(row) {
  const m = P && P.matchday; if (!m || !Array.isArray(m.blocks)) return "";
  return `<h2>${esc(m.heading || "Día de partido")}</h2>
    <article class="day" style="--c:var(--danger)">
      <div class="day-head"><div><div class="label">${esc(m.label)}</div><h3>${esc(m.title)}</h3></div><div class="dose">Antes de<br>competir</div></div>
      ${m.blocks.map((b) => `<div class="sec">${esc(b.sec)}</div>${(b.rows || []).map(row).join("")}`).join("")}
      ${m.note ? `<div class="note">${esc(m.note)}</div>` : ""}
    </article>`;
}

// =====================================================================
//  CARGAS Y TESTS (los usa el atleta para sí mismo y el entrenador en cada ficha)
// =====================================================================
function exerciseOptions() {
  if (!P) return "";
  return P.days.map((d) => "ABC".split("").map((v) => `<optgroup label="${esc(d.title)} · Rutina ${v}">${d.ex[v].map((e) => `<option>${esc(e[0])}</option>`).join("")}</optgroup>`).join("")).join("");
}
function recordsHTML(loads, tests, weight) {
  const best = {}; loads.forEach((r) => { if (best[r.exercise] == null || +r.kg > best[r.exercise]) best[r.exercise] = +r.kg; });
  return `
  <div class="panel">
    <h3>Registrar cargas</h3>
    <p class="muted" style="margin:4px 0 10px;font-size:14px">Anota el peso usado en cada ejercicio para ver el progreso.</p>
    <div class="grid2">
      <label class="field full"><span class="label">Ejercicio</span><select id="r-ej">${exerciseOptions()}</select></label>
      <label class="field"><span class="label">Peso (kg)</span><input id="r-kg" type="number" inputmode="decimal" step="0.5" min="0" max="400"></label>
      <label class="field"><span class="label">Series × reps</span><input id="r-sr" placeholder="4x8" maxlength="8"></label>
      <label class="field"><span class="label">Fecha</span><input id="r-fecha" type="date" value="${todayISO()}" max="${todayISO()}"></label>
      <label class="field"><span class="label">RPE (1–10)</span><input id="r-rpe" type="number" inputmode="numeric" min="1" max="10"></label>
    </div>
    <div class="row" style="margin-top:12px"><button class="btn" id="addReg">Añadir registro</button><span id="regMsg" class="err"></span></div>
    ${loads.length ? `<div class="tbl"><table><thead><tr><th>Fecha</th><th>Ejercicio</th><th>Kg</th><th>Series</th><th>RPE</th><th></th></tr></thead><tbody>
      ${loads.map((r) => `<tr><td>${fmtDate(r.day)}</td><td>${esc(r.exercise)}</td><td class="${best[r.exercise] === +r.kg ? "best" : ""}">${esc(r.kg)}</td><td>${esc(r.sets_reps || "")}</td><td>${esc(r.rpe ?? "")}</td><td class="x"><button aria-label="Borrar registro" data-delload="${esc(r.id)}">✕</button></td></tr>`).join("")}
    </tbody></table></div><p class="muted" style="font-size:12px;margin:6px 0 0">En verde, la mejor marca en cada ejercicio.</p>` : `<div class="empty">Sin cargas registradas.</div>`}
  </div>
  <div class="panel">
    <h3>Tests físicos</h3>
    <p class="muted" style="margin:4px 0 10px;font-size:14px">Repite en la semana 1 y la semana 8 para medir la mejora.</p>
    <div class="grid2">
      <label class="field"><span class="label">Salto vertical (cm)</span><input id="t-salto" type="number" inputmode="decimal" step="0.5"></label>
      <label class="field"><span class="label">Sprint 10 m (s)</span><input id="t-sprint" type="number" inputmode="decimal" step="0.01"></label>
      <label class="field"><span class="label">Test de araña (s)</span><input id="t-agil" type="number" inputmode="decimal" step="0.01"></label>
      <label class="field"><span class="label">Peso ese día (kg)</span><input id="t-peso" type="number" inputmode="decimal" step="0.1" value="${esc(weight ?? "")}"></label>
      <label class="field"><span class="label">Fecha</span><input id="t-fecha" type="date" value="${todayISO()}" max="${todayISO()}"></label>
    </div>
    <div class="row" style="margin-top:12px"><button class="btn" id="addTest">Guardar test</button><span id="testMsg" class="err"></span></div>
    ${tests.length ? `<div class="tbl"><table><thead><tr><th>Fecha</th><th>Salto</th><th>10 m</th><th>Araña</th><th>Peso</th><th></th></tr></thead><tbody>
      ${tests.map((t) => `<tr><td>${fmtDate(t.day)}</td><td>${esc(t.jump_cm ?? "—")} cm</td><td>${esc(t.sprint_s ?? "—")} s</td><td>${esc(t.agility_s ?? "—")} s</td><td>${esc(t.weight_kg ?? "—")} kg</td><td class="x"><button aria-label="Borrar test" data-deltest="${esc(t.id)}">✕</button></td></tr>`).join("")}
    </tbody></table></div>` : `<div class="empty">Sin tests todavía.</div>`}
  </div>`;
}
const numOrNull = (id) => { const v = $(id)?.value; return v === "" || v == null ? null : +v; };
async function addLoadFor(userId) {
  const kg = numOrNull("#r-kg"); if (kg == null) { $("#regMsg").textContent = "Indica el peso en kg."; return false; }
  await rpc("add_load", { p_user: userId, p_exercise: $("#r-ej").value, p_kg: kg, p_sets: $("#r-sr").value.trim() || null, p_rpe: numOrNull("#r-rpe"), p_day: $("#r-fecha").value || todayISO() });
  return true;
}
async function addTestFor(userId) {
  const j = numOrNull("#t-salto"), s = numOrNull("#t-sprint"), a = numOrNull("#t-agil");
  if (j == null && s == null && a == null) { $("#testMsg").textContent = "Rellena al menos un test."; return false; }
  await rpc("add_test", { p_user: userId, p_jump: j, p_sprint: s, p_agility: a, p_weight: numOrNull("#t-peso"), p_day: $("#t-fecha").value || todayISO() });
  return true;
}
async function fetchRecords(userId) {
  const [l, t] = await Promise.all([
    q(sb.from("loads").select("*").eq("user_id", userId).order("day", { ascending: false }).order("created_at", { ascending: false }).limit(500)),
    q(sb.from("tests").select("*").eq("user_id", userId).order("day", { ascending: false }).limit(200)),
  ]);
  return { l, t };
}

async function renderMyProgress() {
  if (!P) { $("#app").innerHTML = lockedCard(); return; }
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando…</p>`;
  try { const r = await fetchRecords(me.id); myLoads = r.l; myTests = r.t; } catch (e) { $("#app").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (tab !== "progreso") return;
  $("#app").innerHTML = `<h2>Mi progreso</h2><button class="btn" style="width:100%;margin:4px 0 14px" data-myreport="1">📊 Mi resumen del mes</button>${recordsHTML(myLoads, myTests, me.weight_kg)}`;
}

// =====================================================================
//  PERFIL
// =====================================================================
// Nivel y posición: en pádel se ven tal cual; en los demás programas, nivel de experiencia y sin posición
const LEVEL_TEXT = { "Iniciación": "Empiezo ahora o hace mucho que no entreno", "Intermedio": "Entreno de vez en cuando", "Avanzado": "Entreno con regularidad", "Competición": "Entreno mucho o compito" };
function athleteFields(a, levels, progId = 1) {
  const padel = +progId === 1;
  const side = padel
    ? `<label class="field"><span class="label">Posición en pista</span><select id="f-lado">${SIDES.map((l) => `<option ${a.side === l ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`
    : `<input type="hidden" id="f-lado" value="${esc(SIDES.includes(a.side) ? a.side : SIDES[0])}">`;
  return `<div class="grid2">
    <label class="field full"><span class="label">Nombre</span><input id="f-nombre" value="${esc(a.name)}" maxlength="40"></label>
    <label class="field ${padel ? "" : "full"}"><span class="label">${padel ? "Nivel de pádel" : "Experiencia entrenando"}</span><select id="f-nivel">${levels.map((l) => `<option value="${esc(l)}" ${a.level === l ? "selected" : ""}>${esc(padel ? l : LEVEL_TEXT[l] || l)}</option>`).join("")}</select></label>
    ${side}
    <label class="field"><span class="label">Edad (años)</span><input id="f-edad" type="number" inputmode="numeric" min="10" max="90" value="${esc(a.age ?? "")}"></label>
    <label class="field"><span class="label">Altura (cm)</span><input id="f-altura" type="number" inputmode="decimal" min="120" max="230" value="${esc(a.height_cm ?? "")}"></label>
    <label class="field"><span class="label">Peso corporal (kg)</span><input id="f-peso" type="number" inputmode="decimal" step="0.1" min="30" max="200" value="${esc(a.weight_kg ?? "")}"></label>
    <label class="field full"><span class="label">Objetivo final</span><select id="f-objetivo"><option value="">Elige tu objetivo…</option>${GOALS.map((g) => `<option ${a.goal === g ? "selected" : ""}>${esc(g)}</option>`).join("")}</select></label>
    <label class="field full"><span class="label">Cuéntalo con tus palabras (opcional)</span><input id="f-objetivo-txt" value="${esc(a.goal_detail ?? "")}" maxlength="300" placeholder="Ej.: bajar 5 kg antes del verano, ganar el torneo de mi club…"></label>
    ${weekFields(a, padel)}
    ${[6, 7].includes(+progId) ? "" : homeFields(a)}
    <label class="field full"><span class="label">¿Tienes alguna lesión, dolor o patología?</span><select id="f-lesion"><option value="">Elige…</option><option value="no" ${a.has_injury === false ? "selected" : ""}>No</option><option value="si" ${a.has_injury ? "selected" : ""}>Sí</option></select></label>
    <label class="field full" id="f-lesion-box" ${a.has_injury ? "" : "hidden"}><span class="label">¿Cuál? Desde cuándo y si te sigue molestando</span><input id="f-lesiones" value="${esc(a.injuries ?? "")}" maxlength="400" placeholder="Ej.: tendinitis rotuliana derecha desde 2024, hipertensión, asma…">
      <span class="label" style="margin-top:10px;display:block">¿Qué zona? Marca todas las que te molesten</span>
      <span class="pick" style="margin-top:6px">${Object.entries(ZONES).map(([k, n]) => `<label class="pick-i"><input type="checkbox" class="f-zona" value="${k}" ${(a.injury_zones || []).includes(k) ? "checked" : ""}> ${esc(n)}</label>`).join("")}</span></label>
    <label class="field full"><span class="label">Otras notas</span><input id="f-notas" value="${esc(a.notes ?? "")}" maxlength="300"></label>
  </div>`;
}
// Dónde entrena: gimnasio o casa, y con qué material (se guarda en week_plan.home)
function homeFields(a) {
  const hm = a.week_plan?.home || {}, on = !!hm.on, eq = Array.isArray(hm.eq) ? hm.eq : [];
  return `<label class="field full"><span class="label">¿Dónde vas a entrenar?</span><select id="f-lugar"><option value="gym" ${on ? "" : "selected"}>En el gimnasio</option><option value="casa" ${on ? "selected" : ""}>En casa</option></select></label>
    <div class="field full" id="f-lugar-box" style="${on ? "" : "display:none"}"><span class="label">¿Qué material tienes en casa? Marca todo lo que tengas</span>
      <span class="pick" style="margin-top:6px">${Object.entries(EQ).map(([k, n]) => `<label class="pick-i"><input type="checkbox" class="f-eq" value="${k}" ${eq.includes(k) ? "checked" : ""}> ${esc(n)}</label>`).join("")}</span>
      <span class="muted" style="display:block;font-size:13px;margin-top:8px">Si no marcas nada, el plan será sin material (peso corporal, una silla y una mochila). Los ejercicios que necesitan otra cosa se cambian solos por otros del mismo movimiento.</span></div>`;
}
// Disponibilidad semanal: días de físico y, en pádel, días de pista
// Solo el entrenador, en la ficha del atleta: qué sesión hace cada día de entreno (su semana habitual)
function cpickBox(a, wp) {
  const pr = (typeof detail !== "undefined" && detail?.a?.id === a.id && detail.prog) || P;
  if (!me?.is_admin || a.id === me.id || !pr?.days?.length) return "";
  const pid = +(a.program_id) || 1, fis = wp.fis || {}, cp = wp.cpick || {};
  const opts = [["", "Automática (la que le toca)"], ...pr.days.filter((x) => !String(x.key).startsWith("run_")).flatMap((x) => pid === 1 && x.key === "agil" ? [["agil~plio", "Pliometría"], ["agil~agil", "Agilidad"]] : [[x.key, String(x.title || x.key).replace(/^Día \d+\s*·\s*/i, "")]])];
  return `<div style="margin-top:12px"><span class="label">¿Qué sesión hace cada día? <span class="muted" style="font-weight:600">(solo lo ves tú)</span></span>
    <span class="muted" style="display:block;font-size:12px;margin:2px 0 6px">Elige qué entrena cada día (por ejemplo pierna, torso o brazos). Puedes repetir una sesión en dos días. «Automática» = la que le toca según su plan.</span>
    ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<div class="row f-cpick-row" data-day="${i}" style="gap:8px;align-items:center;margin-top:6px;${i in fis ? "" : "display:none"}"><b style="min-width:90px">${DOW[i]}</b>
      <select class="f-cpick" data-day="${i}" style="flex:1;font-size:16px">${opts.map(([v, t]) => `<option value="${esc(v)}" ${(cp[i] || "") === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`).join("")}</div>`;
}
function weekFields(a, padel) {
  const wp = a.week_plan || {}, fis = wp.fis || {}, pad = wp.pad || {};
  const chips = (cls, has) => `<span class="pick days" style="margin-top:6px">${DOW_SHORT.map((d, i) => `<label class="pick-i"><input type="checkbox" class="${cls}" value="${i}" ${has(i) ? "checked" : ""}> ${d}</label>`).join("")}</span>`;
  const fisBox = `<div class="field full" id="f-week" data-want="${esc(a.want_days ?? "")}" data-pdays="${esc(a.padel_days ?? "")}" data-pdows="${esc((a.padel_dows || []).join(","))}">
      <span class="label">${padel ? "¿Qué días entrenas el físico (gimnasio)? Marca los días y pon la hora" : "¿Qué días vas a entrenar? Marca los días y pon la hora"}</span>
      ${chips("f-fdia", (i) => i in fis)}<div class="wk-rows" id="f-fis-rows">${fisRows(fis)}</div>${cpickBox(a, wp)}</div>`;
  const ad = addonOf(a);
  if (!padel) return fisBox + (ad ? `<p class="muted" style="font-size:13px;margin:-4px 0 0">🏃 Marca todos tus días de entreno. Después de 2 días seguidos de físico, el 3.º será carrera ${ad.prog === 7 ? "10 km" : "5 km"}; el sábado también.</p>` : "");
  const pdOld = (a.padel_dows || []);
  return fisBox + `<div class="field full"><span class="label">¿Qué días juegas pádel? Marca los días, el tipo de partido y la hora</span>
      ${chips("f-pdia", (i) => i in pad || (!wp.pad && pdOld.includes(i)))}<div class="wk-rows" id="f-pad-rows">${padRows(wp.pad ? pad : Object.fromEntries(pdOld.map((i) => [i, {}])))}</div>
      <span class="muted" style="display:block;font-size:13px;margin-top:8px"><b>Técnico:</b> clase, entreno o partido suave. <b>Intenso:</b> partido de competición o muy exigente. Así coloco el físico para que llegues fresco a los partidos fuertes.</span>
      <label class="pick-i" style="margin-top:10px"><input type="checkbox" id="f-nopadel" ${a.padel_days === 0 ? "checked" : ""}> Ahora mismo no juego pádel</label></div>`;
}
const runRows = (run) => Object.keys(run).map(Number).sort((x, y) => x - y).map((i) => `<div class="wk-row"><b>${DOW[i]}</b><label class="wk-t"><span>Hora</span><input type="time" class="f-rh" data-day="${i}" value="${esc(run[i] || "")}"></label></div>`).join("");
const runBox = (run, n, km) => `<div class="field full" style="margin-top:12px"><span class="label">Días de carrera (${km}) y hora · ${n} ${n === 1 ? "sesión" : "sesiones"}</span>
  <span class="pick days" style="margin-top:6px">${DOW_SHORT.map((d, i) => `<label class="pick-i"><input type="checkbox" class="f-rdia" value="${i}" ${i in run ? "checked" : ""}> ${d}</label>`).join("")}</span>
  <div class="wk-rows" id="f-run-rows">${runRows(run)}</div>
  <span class="muted" style="display:block;font-size:13px;margin-top:8px">Si no marcas ${n === 1 ? "el día" : `los ${n} días`}, la carrera va sola: después de cada 2 días de físico, el siguiente es de carrera.</span></div>`;
const fisRows = (fis) => Object.keys(fis).map(Number).sort((x, y) => x - y).map((i) => `<div class="wk-row"><b>${DOW[i]}</b><label class="wk-t"><span>Hora</span><input type="time" class="f-fh" data-day="${i}" value="${esc(fis[i] || "")}"></label></div>`).join("");
const padRows = (pad) => Object.keys(pad).map(Number).sort((x, y) => x - y).map((i) => `<div class="wk-row pad"><b>${DOW[i]}</b>
  <select class="f-pt" data-day="${i}" aria-label="Tipo de partido del ${DOW[i]}"><option value="">Tipo…</option><option value="tecnico" ${pad[i]?.t === "tecnico" ? "selected" : ""}>Técnico</option><option value="intenso" ${pad[i]?.t === "intenso" ? "selected" : ""}>Intenso</option></select>
  <label class="wk-t"><span>Hora</span><input type="time" class="f-ph" data-day="${i}" value="${esc(pad[i]?.h || "")}"></label></div>`).join("");
const HHMM = (v) => (/^\d{2}:\d{2}$/.test(v || "") ? v : "");
function readWeek() {
  const fis = {}, pad = {}, run = {};
  document.querySelectorAll(".f-rdia:checked").forEach((x) => { run[x.value] = HHMM(document.querySelector(`.f-rh[data-day="${x.value}"]`)?.value); });
  document.querySelectorAll(".f-fdia:checked").forEach((x) => { fis[x.value] = HHMM(document.querySelector(`.f-fh[data-day="${x.value}"]`)?.value); });
  document.querySelectorAll(".f-pdia:checked").forEach((x) => { const t = document.querySelector(`.f-pt[data-day="${x.value}"]`)?.value;
    pad[x.value] = { t: t === "tecnico" || t === "intenso" ? t : "", h: HHMM(document.querySelector(`.f-ph[data-day="${x.value}"]`)?.value) }; });
  const out = { fis, pad }; if (Object.keys(run).length) out.run = run;
  if ($("#f-comp")?.checked) { const c = [...document.querySelectorAll(".f-cdia:checked")].map((x) => +x.value).sort((a, b) => a - b); if (c.length) out.comp = c;
  }
  { const c = out.comp || [], cp = {}; document.querySelectorAll(".f-cpick").forEach((x) => { const d = +x.dataset.day; if (x.value && d in fis && !c.includes(d) && (c.length || !x.value.startsWith("_"))) cp[d] = x.value; }); if (Object.keys(cp).length) out.cpick = cp; }
  return out;
}
document.addEventListener("change", (e) => {
  if (e.target.classList?.contains("f-fdia") || e.target.classList?.contains("f-pdia") || e.target.classList?.contains("f-rdia")) {
    const w = readWeek();
    const rr = $("#f-run-rows"); if (rr) rr.innerHTML = runRows(w.run || {});
    const fr = $("#f-fis-rows"); if (fr) fr.innerHTML = fisRows(w.fis);
    const pr = $("#f-pad-rows"); if (pr) pr.innerHTML = padRows(w.pad);
    if (e.target.classList.contains("f-pdia") && e.target.checked && $("#f-nopadel")) $("#f-nopadel").checked = false;
  }
  if (e.target.matches?.(".f-fdia,.f-cdia")) {   // mostrar el selector de sesión solo en los días de físico
    const f = new Set([...document.querySelectorAll(".f-fdia:checked")].map((x) => +x.value)), c = new Set([...document.querySelectorAll(".f-cdia:checked")].map((x) => +x.value));
    document.querySelectorAll(".f-cpick-row").forEach((rw) => { const d = +rw.dataset.day; rw.style.display = f.has(d) && !c.has(d) ? "" : "none"; });
  }
  if (e.target.id === "f-comp") {
    const bx = $("#f-comp-box"); if (bx) bx.hidden = !e.target.checked;
    const lb = $("#f-fis-lbl"); if (lb && e.target.checked) lb.textContent = "¿Qué días puedes entrenar físico esta semana? Marca los días y la hora";
  }
  if (e.target.id === "f-nopadel" && e.target.checked) { document.querySelectorAll(".f-pdia:checked").forEach((x) => (x.checked = false)); const pr = $("#f-pad-rows"); if (pr) pr.innerHTML = ""; }
});
// Casillas de zonas y días: cuadrícula para que ningún nombre se corte en el móvil
(() => { const st = document.createElement("style"); st.textContent = `
.pick{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.pick.days{grid-template-columns:repeat(4,minmax(0,1fr))}
.pick-i{display:flex;align-items:center;gap:8px;min-width:0;border:1px solid var(--line);background:var(--surface);color:var(--fg);border-radius:12px;padding:10px 12px;font-weight:600;font-size:15px;line-height:1.25;cursor:pointer;text-transform:none;letter-spacing:0}
.pick.days .pick-i{justify-content:center;padding:10px 4px;gap:5px;font-size:14px}
.pick-i input{flex:none;width:18px;height:18px;margin:0;accent-color:var(--fg)}
.pick-i:has(input:checked){border-color:var(--fg);background:var(--fg);color:var(--bg)}
.pick-i:has(input:checked) input{accent-color:var(--bg)}
.side{display:block;text-align:right;font:800 12px var(--body);letter-spacing:.06em;text-transform:uppercase;color:var(--ball-deep);margin-top:2px}
.pct{display:inline-block;background:var(--pelota,#DCF23F);color:#111113;border-radius:999px;padding:1px 8px;font:800 12px var(--body);vertical-align:middle;white-space:nowrap}
.pick.days .pick-i{position:relative;padding:11px 2px}
.pick.days input{position:absolute;opacity:0;pointer-events:none}
.pick-i:has(input:focus-visible){outline:2px solid var(--fg);outline-offset:2px}
.wk-rows{display:grid;gap:8px;margin-top:8px}.wk-rows:empty{display:none}
.wk-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;border:1px solid var(--line);border-radius:12px;padding:8px 10px;background:var(--surface)}
.wk-row b{flex:1 1 84px;font-size:15px}
.wk-row.pad b{flex-basis:100%}
.wk-row.pad select{flex:1 1 120px}
.wk-row select{flex:0 0 auto;width:auto;min-width:108px;padding:8px 10px}
.wk-t{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);text-transform:none;letter-spacing:0;font-weight:600}
.wk-t input{width:auto;min-width:96px;padding:8px 8px}
@media (max-width:380px){.pick:not(.days){grid-template-columns:1fr}}`; document.head.appendChild(st); })();
const GOALS = ["Perder grasa", "Ganar músculo", "Rendir más en mi deporte", "Preparar una competición", "Salud y bienestar", "Volver tras una lesión", "Otro"];
function readHealth() {
  const l = $("#f-lesion").value;
  return { p_has_injury: l === "" ? null : l === "si", p_injuries: $("#f-lesiones").value.replace(/[<>]/g, "").trim(),
    p_goal: $("#f-objetivo").value || null, p_goal_detail: $("#f-objetivo-txt").value.replace(/[<>]/g, "").trim(),
    p_zones: [...document.querySelectorAll(".f-zona:checked")].map((x) => x.value),
    ...weekHealth() };
}
// Días y número de días: salen de lo que marca en "Su semana". Si no marca nada, se mantiene lo que tenía.
function weekHealth() {
  const box = $("#f-week"), w = readWeek(), fd = Object.keys(w.fis).map(Number), pd = Object.keys(w.pad).map(Number);
  const old = (k) => (box?.dataset[k] !== "" && box?.dataset[k] != null ? box.dataset[k] : null);
  const no = $("#f-nopadel")?.checked, hasPad = !!document.querySelector(".f-pdia");
  return { p_want_days: fd.length || (old("want") != null ? +old("want") : null),
    p_padel_days: !hasPad ? (old("pdays") != null ? +old("pdays") : null) : pd.length ? pd.length : no ? 0 : null,
    p_padel_dows: !hasPad ? (old("pdows") ? old("pdows").split(",").map(Number) : null) : pd.length ? pd.sort((x, y) => x - y) : null };
}
function weekPlanOut(prev) {
  const w = readWeek(), weeks = pruneWeeks(prev?.weeks);
  if (Object.keys(weeks).length) w.weeks = weeks;
  const lg = $("#f-lugar");
  if (lg) { if (lg.value === "casa") w.home = { on: true, eq: [...document.querySelectorAll(".f-eq:checked")].map((x) => x.value) }; }
  else if (prev?.home) w.home = prev.home;
  return Object.keys(w.fis).length || Object.keys(w.pad).length || w.run || w.weeks || w.home ? w : null;
}
document.addEventListener("change", (e) => { if (e.target.id === "f-lesion") { const b = $("#f-lesion-box"); if (b) b.hidden = e.target.value !== "si"; } if (e.target.id === "f-lugar") { const b = $("#f-lugar-box"); if (b) b.style.display = e.target.value === "casa" ? "" : "none"; } if (e.target.id === "f-padel") { const b = $("#f-padel-box"); if (b) b.hidden = !(+e.target.value > 0); } });
function readFields() {
  return { p_name: $("#f-nombre").value.replace(/[<>]/g, "").trim(), p_level: $("#f-nivel").value, p_side: $("#f-lado").value,
    p_age: numOrNull("#f-edad"), p_height: numOrNull("#f-altura"), p_weight: numOrNull("#f-peso"), p_notes: $("#f-notas").value.replace(/[<>]/g, "").trim() };
}
const LEVELS_DEFAULT = ["Iniciación", "Intermedio", "Avanzado", "Competición"];

async function renderProfile() {
  let hasCode = true; try { hasCode = await rpc("has_recovery_code"); } catch (_) {}
  const pushOn = await pushState();
  const status = me.is_admin ? `<span class="pill">Entrenador</span>` : isActive(me) ? `<span class="pill">Plan activo${me.paid_until ? " hasta " + fmtDate(me.paid_until) : ""}</span>` : `<span class="pill off">Pendiente de activar</span>`;
  $("#app").innerHTML = `
  <div class="row" style="gap:12px;margin-top:22px">${avatarHTML(me)}
    <div style="min-width:0;flex:1"><h2 style="margin:0">${esc(me.name)}</h2>${status}</div></div>
  ${avatarEditHTML(me)}
  ${me.is_admin ? "" : `<div class="panel"><h3>Tu actividad</h3>${isActive(me)
    ? `<p style="margin:6px 0 0;font-size:15px"><b>${esc(progName(myProg()))}</b></p><p class="muted" style="font-size:14px;margin:4px 0 0">Si quieres cambiar de actividad, coméntalo con Zeben.</p>`
    : `<p class="muted" style="font-size:14px;margin:4px 0 10px">Elige qué quieres entrenar. Zeben lo verá al activar tu plan.</p><div class="chips">${Object.entries(PROGRAMS).map(([id, n]) => `<button class="chip" data-myprog="${id}" aria-pressed="${+id === myProg()}">${esc(n)}</button>`).join("")}</div>`}</div>`}
  <div class="panel"><h3>Mis datos</h3><div style="margin-top:12px">${athleteFields(me, P?.levels || LEVELS_DEFAULT, myProg())}</div>
    <div class="row" style="margin-top:14px"><button class="btn" id="saveMe">Guardar</button></div><div id="meMsg" class="err"></div></div>
  <div class="panel"><h3>Avisos en este móvil</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">${me.is_admin ? "Te avisa cuando se apunta un atleta nuevo y cuando la app tiene un error." : "Te avisa cuando Zeben active tu plan."} En iPhone, primero añade la app a la pantalla de inicio.</p>
    <button class="btn ${pushOn ? "ghost" : ""}" id="pushBtn">${pushOn ? "Desactivar avisos" : "Activar avisos en este móvil"}</button></div>
  <div class="panel"><h3>Seguridad</h3>
    ${hasCode ? "" : `<div class="banner" style="margin-top:8px">No tienes código de recuperación. Créalo para no perder el acceso si olvidas el PIN.</div>`}
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="newCode">${hasCode ? "Crear código nuevo" : "Crear código de recuperación"}</button><button class="btn ghost" id="chPin">Cambiar PIN</button></div>
    <div id="pinBox"></div></div>
  <div class="panel"><h3>Mis datos y mi cuenta</h3>
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="exportMe">Descargar mis datos</button><button class="btn ghost" id="logout">Cerrar sesión</button></div>
    ${me.is_admin ? "" : `<div style="margin-top:14px" id="delZone"><button class="btn danger sm" id="askDelMe">Borrar mi cuenta</button></div>`}
  </div>`;
}

async function savePin() {
  const a = $("#p1").value.trim(), b = $("#p2").value.trim(), m = $("#pinMsg");
  if (!/^\d{4}$/.test(a)) return (m.textContent = "El PIN tiene que ser de 4 cifras.");
  if (/^(\d)\1{3}$|^(0123|1234|2345|3456|4567|5678|6789|9876|4321)$/.test(a)) return (m.textContent = "Ese PIN es muy fácil de adivinar.");
  if (a !== b) return (m.textContent = "Los dos PIN no coinciden.");
  const phone = me.phone || normPhone((await sb.auth.getUser()).data.user?.email?.split("@")[0]);
  const { error } = await sb.auth.updateUser({ password: passwordOf(phone, a) });
  if (error) { m.textContent = friendly(error); return; }
  $("#pinBox").innerHTML = ""; toast("PIN cambiado");
}

// ---------- Avisos (Web Push) ----------
async function pushState() {
  try { const r = await navigator.serviceWorker?.getRegistration(); const s = await r?.pushManager?.getSubscription(); return !!s; } catch (_) { return false; }
}
function b64ToBytes(b64) { const p = "=".repeat((4 - (b64.length % 4)) % 4); const s = atob((b64 + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, (c) => c.charCodeAt(0)); }
async function togglePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) { toast("Este navegador no admite avisos. En iPhone, añade la app a la pantalla de inicio."); return; }
  const reg = await navigator.serviceWorker.ready;
  const cur = await reg.pushManager.getSubscription();
  if (cur) { await rpc("delete_push", { p_endpoint: cur.endpoint }).catch(() => {}); await cur.unsubscribe(); toast("Avisos desactivados"); return renderProfile(); }
  if ((await Notification.requestPermission()) !== "granted") { toast("Has bloqueado los avisos. Actívalos en los ajustes del navegador."); return; }
  const { publicKey } = await callFn("notify", { action: "key" });
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  const j = sub.toJSON();
  await rpc("save_push", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
  toast("Avisos activados"); renderProfile();
}

async function exportMine() {
  const data = await rpc("export_my_data");
  downloadJSON(data, `zeben-mis-datos-${todayISO()}.json`);
}
function downloadJSON(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
// Protección del contenido: sin copiar texto y plan desenfocado al salir de la app (sin marca de agua)
function setWatermark() {
  document.getElementById("wm")?.remove();
  document.body.classList.toggle("protect", !!me && !me.is_admin);
}
document.addEventListener("visibilitychange", () => { document.body.classList.toggle("hidden-app", document.hidden && document.body.classList.contains("protect")); });
document.addEventListener("copy", (e) => { if (document.body.classList.contains("protect") && !e.target.closest?.("input,textarea")) e.preventDefault(); });
document.addEventListener("contextmenu", (e) => { if (document.body.classList.contains("protect") && e.target.closest?.("#app") && !e.target.closest("input,textarea,a")) e.preventDefault(); });

async function logout() {
  try { const r = await navigator.serviceWorker?.getRegistration(); const s = await r?.pushManager?.getSubscription(); if (s) { await rpc("delete_push", { p_endpoint: s.endpoint }).catch(() => {}); await s.unsubscribe(); } } catch (_) {}
  await sb.auth.signOut(); me = null; P = null; done = {}; viewAs = null; lastViewed = null; viewKey = ""; athletes = []; detail = null; setWatermark();
  history.replaceState(null, "", location.pathname); renderAuth("login");
}

// =====================================================================
//  ENTRENADOR: ATLETAS
// =====================================================================
function accessPill(a) {
  if (a.is_admin) return `<span class="pill">Entrenador</span>`;
  if (!a.active) return `<span class="pill off">Pendiente</span>`;
  if (a.paid_until && a.paid_until < todayISO()) return `<span class="pill warn">Caducado</span>`;
  return `<span class="pill">${a.paid_until ? "Hasta " + fmtDate(a.paid_until) : "Activo"}</span>`;
}
async function renderAthletes() {
  if (openId) return renderAthlete();
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando…</p>`;
  try { athletes = await q(sb.from("profiles").select("*").order("name")); } catch (e) { $("#app").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (tab !== "atletas") return;
  if (reportOn) return renderReport();
  const list = athletes.filter((a) => !a.is_admin);
  const pend = list.filter((a) => !a.active).length;
  $("#app").innerHTML = `
    <div class="row" style="justify-content:space-between;margin-top:22px"><h2 style="margin:0">Mis atletas</h2><span class="muted" style="font-size:14px">${list.length} en total${pend ? ` · ${pend} pendiente${pend > 1 ? "s" : ""}` : ""}</span></div>
    <button class="btn" style="margin-top:12px;width:100%" data-report="1">📊 Resumen mensual de atletas</button>
    <div class="banner">Los atletas se registran solos desde la app. Tú activas su plan cuando te pagan y pones hasta qué fecha.</div>
    <div class="athletes">${list.length ? list.map((a) => `<button class="ath" data-open="${esc(a.id)}">
      ${avatarHTML(a)}
      <span style="min-width:0"><div class="nm">${esc(a.name)}</div>
      <div class="meta">${a.has_injury ? `<b style="color:var(--danger)">⚠ Lesión</b> · ` : ""}${calLap(a) != null && calWeek(a) === 8 ? `<b style="color:var(--danger)">🔄 Fin de bloque</b> · ` : calLap(a) ? `Bloque ${calLap(a) + 1} · ` : ""}${esc(progName(a.program_id))} · ${esc(a.level)} · ${a.age ?? "—"} años · ${a.height_cm ?? "—"} cm · ${a.weight_kg ?? "—"} kg</div></span>
      ${accessPill(a)}</button>`).join("") : `<div class="empty"><b>Todavía no hay atletas.</b><br>Pásales el enlace de la app para que creen su cuenta.</div>`}</div>`;
}

// Plan personalizado del atleta: lo automático y los retoques del entrenador
function customHTML() {
  const a = detail?.a, pr = detail?.prog; if (!a || !pr?.days) return "";
  const cu = detail.custom || {}, pz = personalFor({ ...a, custom: cu }, a.program_id || 1);
  const autoOn = cu.auto !== false, setsSel = Number.isInteger(cu.sets) ? String(cu.sets) : "auto";
  const day = (d) => {
    let changed = 0;
    const rows = "ABC".split("").map((v) => { const used = new Set(); return `<div class="label" style="margin-top:10px">Rutina ${v}</div>` + (d.ex[v] || []).map((e0, i) => {
      if (e0[2] === "sec") return `<div class="muted" style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;padding:8px 0 2px">${esc(e0[0])}</div>`;
      const id = `${d.swapKey || d.key}|${v}|${i}`, r = personalEx(pz, d.swapKey || d.key, v, i, e0, used), mine = !!cu.swaps?.[id];
      if (!r || r.tag) changed++;
      if (detail.editing === id) return `<div class="edrow" style="margin-top:6px"><div class="grid2">
          <label class="field full"><span class="label">Ejercicio para ${esc(a.name)}</span><input id="cx-n" maxlength="120" value="${esc(r ? r.e[0] : e0[0])}"></label>
          <label class="field full"><span class="label">Indicación</span><input id="cx-c" maxlength="300" value="${esc(r ? r.e[1] : e0[1])}"></label>
          <label class="field full"><span class="label">Vídeo: enlace de YouTube o palabras para buscar</span><input id="cx-v" maxlength="300" value="${esc(r ? r.e[3] : e0[3])}"></label></div>
          <div class="row" style="margin-top:8px"><button class="btn sm" data-cs="${esc(id)}">Guardar para ${esc(a.name)}</button><button class="btn ghost sm" data-cc="1">Cancelar</button></div></div>`;
      return `<div class="row" style="justify-content:space-between;gap:8px;padding:7px 0;border-top:1px solid var(--line)">
        <span style="min-width:0;flex:1;font-size:14px">${r ? esc(r.e[0]) : `<s class="muted">${esc(e0[0])}</s> <span class="muted">· quitado</span>`}${r && r.tag ? `<br><small style="color:var(--ball-deep)">↻ ${esc(r.tag)}</small>` : ""}</span>
        <span class="row" style="gap:4px">${mine ? `<button class="btn ghost sm" data-cr="${esc(id)}">Restaurar</button>` : `<button class="btn ghost sm" data-cx="${esc(id)}">Cambiar</button><button class="btn danger sm" data-cq="${esc(id)}" aria-label="Quitar ${esc(e0[0])}">Quitar</button>`}</span></div>`;
    }).join(""); }).join("");
    return `<details style="margin-top:10px" ${detail.open?.has(d.key) ? "open" : ""} data-cday="${esc(d.key)}"><summary><b>${esc(d.title)}</b> <span class="muted" style="font-size:13px">${changed ? `· ${changed} cambio${changed > 1 ? "s" : ""}` : ""}</span></summary>${rows}</details>`;
  };
  return `<div class="panel" id="customPanel"><h3>Plan personalizado</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">Aquí ves las rutinas A, B y C. Desde la semana 4A la app cambia sola cada ejercicio por otro con el mismo objetivo, para que cada semana sea distinta. La app adapta el plan a su objetivo y a su lesión. Aquí lo ves y puedes cambiar o quitar ejercicios solo para ${esc(a.name)}.</p>
    <div class="label">Adaptación automática</div>
    <div class="chips" style="margin-top:6px"><button class="chip" data-cauto="1" aria-pressed="${autoOn}">Activada</button><button class="chip" data-cauto="0" aria-pressed="${!autoOn}">Desactivada</button></div>
    <div class="label" style="margin-top:12px">Semana del plan</div>
    <p style="margin:4px 0 6px;font-size:14px">${calWeek({ custom: cu }) ? `Va en la <b>semana ${wkLabel(calWeek({ custom: cu }))}</b>. Sube sola cada lunes.` : `<span class="muted">Automática por sesiones hechas: avanza cuando marca todas las de su semana.</span>`}</p>
    <div class="chips" style="margin-top:6px">${[1, 2, 3, 4, 5, 6, 7, 8].map((w) => `<button class="chip" data-cweek="${w}" aria-pressed="${calWeek({ custom: cu }) === w}">${wkLabel(w)}</button>`).join("")}</div>
    ${cu.start ? `<button class="btn ghost sm" style="margin-top:8px" data-cweek="0">Volver a automática por sesiones</button>` : ""}
    <div class="label" style="margin-top:12px">Días por semana</div>
    <div class="chips" style="margin-top:6px"><button class="chip" data-cfreq="def" aria-pressed="${!cu.freq}">${autoFreq(pr, a) ? `Lo que pidió (${autoFreq(pr, a)})` : `Programa (${pr.days.filter((d) => !d.extra).length})`}</button>${[...new Set(["1", "2", ...Object.keys(pr.freq || {})])].map((n) => `<button class="chip" data-cfreq="${n}" aria-pressed="${String(cu.freq) === n}">${n === "1" ? "1 día" : n + " días"}</button>`).join("")}</div>
    ${(a.program_id || 1) === 5 ? `<p class="muted" style="font-size:13px;margin:6px 0 0">En post parto, como mucho 5 días.</p>` : ""}
    ${(a.program_id || 1) === 4 ? `<div class="label" style="margin-top:12px">Carrera extra</div>
    <div class="chips" style="margin-top:6px">${[["0", "Sin carrera"], ["6", "5 km"], ["7", "10 km"]].map(([k, n]) => `<button class="chip" data-cadd="${k}" aria-pressed="${String(cu.addon?.prog || 0) === k}">${n}</button>`).join("")}</div>
    ${cu.addon ? `<div class="chips" style="margin-top:6px">${[1, 2, 3].map((n) => `<button class="chip" data-caddn="${n}" aria-pressed="${(cu.addon.n || 2) === n}">${n} día${n > 1 ? "s" : ""} de carrera</button>`).join("")}</div>` : ""}
    <p class="muted" style="font-size:13px;margin:6px 0 0">Le sale una pestaña más en Mi plan con su plan de carrera, además de musculación.</p>` : ""}
    <div class="label" style="margin-top:12px">Series</div>
    <div class="chips" style="margin-top:6px">${[["auto", "Según objetivo"], ["-1", "−1 serie"], ["0", "Normal"], ["1", "+1 serie"]].map(([k, n]) => `<button class="chip" data-csets="${k}" aria-pressed="${setsSel === k}">${n}</button>`).join("")}</div>
    ${pz.notes.length ? `<ul style="margin:12px 0 0;padding-left:18px;font-size:14px">${pz.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : `<p class="muted" style="font-size:14px;margin:12px 0 0">Sin adaptaciones: el atleta no ha indicado objetivo ni lesión por zonas.</p>`}
    ${sessionsFor(pr, { ...detail.a, custom: cu }, "all").map(day).join("")}
    <div id="cxMsg" class="err"></div></div>`;
}
async function saveCustom(cu) {
  const clean = { ...cu }; if (clean.swaps && !Object.keys(clean.swaps).length) delete clean.swaps;
  if (clean.auto !== false) delete clean.auto; if (!Number.isInteger(clean.sets)) delete clean.sets; if (!Number.isInteger(clean.freq)) delete clean.freq;
  const val = Object.keys(clean).length ? clean : null;
  await rpc("admin_set_athlete_custom", { p_user: detail.a.id, p_custom: val });
  detail.custom = val || {}; detail.a.custom = val; const x = athletes.find((y) => y.id === detail.a.id); if (x) x.custom = val;
}
function redrawCustom() { const el = $("#customPanel"); if (el) el.outerHTML = customHTML(); }
document.addEventListener("toggle", (e) => { const k = e.target.dataset && e.target.dataset.cday; if (k && detail) { detail.open ||= new Set(); e.target.open ? detail.open.add(k) : detail.open.delete(k); } }, true);

// Días de entreno del atleta: un día de la semana para cada sesión
// Peso saludable según la altura (IMC 18,5–24,9) y resumen de objetivo y lesiones, solo para el entrenador
function weightInfo(a) {
  if (!a.height_cm) return null;
  const h = a.height_cm / 100, lo = Math.round(18.5 * h * h), hi = Math.round(24.9 * h * h);
  if (!a.weight_kg) return { lo, hi, txt: "Falta el peso", cls: "" };
  const b = a.weight_kg / (h * h);
  if (b < 18.5) return { lo, hi, bmi: b, txt: `Por debajo (${Math.round(lo - a.weight_kg)} kg para llegar al rango)`, cls: "warn" };
  if (b < 25) return { lo, hi, bmi: b, txt: "Dentro del rango saludable", cls: "ok" };
  if (b < 30) return { lo, hi, bmi: b, txt: `Por encima (${Math.round(a.weight_kg - hi)} kg sobre el rango)`, cls: "warn" };
  return { lo, hi, bmi: b, txt: `Bastante por encima (${Math.round(a.weight_kg - hi)} kg sobre el rango)`, cls: "bad" };
}
function healthHTML(a) {
  const w = weightInfo(a);
  const inj = a.has_injury ? `<div class="banner" style="border-left:4px solid var(--danger)"><b style="color:var(--danger)">Lesión o patología:</b> ${esc(a.injuries || "Sí, sin detallar")}</div>`
    : a.has_injury === false ? `<div class="banner"><b>Lesiones o patologías:</b> ninguna</div>` : `<div class="banner"><b>Lesiones o patologías:</b> sin contestar</div>`;
  const goal = `<div class="banner"><b>Objetivo:</b> ${a.goal ? esc(a.goal) : "sin contestar"}${a.goal_detail ? ` · ${esc(a.goal_detail)}` : ""}</div>`;
  const wt = w ? `<div class="panel"><h3>Peso óptimo</h3>
    <p style="margin:6px 0 0;font-size:15px">Para ${String(a.height_cm).replace(".", ",")} cm, el rango saludable es <b>${w.lo}–${w.hi} kg</b>.</p>
    ${a.weight_kg ? `<p style="margin:6px 0 0;font-size:15px">Pesa <b>${String(a.weight_kg).replace(".", ",")} kg</b> · IMC ${w.bmi.toFixed(1).replace(".", ",")} · <span class="pill" style="display:inline-block;margin-top:4px;line-height:1.35;white-space:normal;color:#fff;background:${w.cls === "ok" ? "#0F7A5A" : w.cls === "warn" ? "#B45309" : "#B42318"}">${esc(w.txt)}</span></p>` : `<p class="muted" style="margin:6px 0 0;font-size:14px">${esc(w.txt)}.</p>`}
    <p class="muted" style="margin:8px 0 0;font-size:13px">Cálculo por IMC (18,5–24,9). No distingue músculo de grasa: en atletas muy musculados puede salir alto sin que sobre peso.</p></div>` : "";
  const pdw = (a.padel_dows || []).slice().sort().map((i) => DOW_SHORT[i]).join(", ");
  const wk = `<div class="banner"><b>Su semana:</b> ${a.want_days ? `quiere entrenar el físico <b>${a.want_days} días</b>` : "días de físico sin contestar"}${(a.program_id || 1) === 1 ? ` · pádel: ${a.padel_days == null ? "sin contestar" : a.padel_days === 0 ? "ahora mismo no juega" : `<b>${a.padel_days} día${a.padel_days > 1 ? "s" : ""}</b>${pdw ? ` (${pdw})` : ""}`}` : ""}</div>`;
  return goal + wk + weekPlanHTML(a) + inj + wt;
}
// ---- Semana de cada lunes: el atleta puede cambiar sus días de esta semana desde Mi plan ----
// off = 0 esta semana, 1 la semana que viene (para preparar la programación con antelación)
let wkOff = 0;
const mondayISO = (off = 0) => { const d = new Date(); d.setDate(d.getDate() - todayDow() + 7 * off); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function pruneWeeks(weeks) {
  const keep = Object.keys(weeks || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-4);
  return Object.fromEntries(keep.map((k) => [k, weeks[k]]));
}
function effWP(who, isCur, off = 0) {
  const b = who?.week_plan || {}, ov = isCur ? b.weeks?.[mondayISO(off)] : null;
  return ov ? { fis: ov.fis || {}, pad: ov.pad || {}, run: ov.run || {}, comp: Array.isArray(ov.comp) ? ov.comp : [], cpick: ov.cpick || {}, thisWeek: true } : { fis: b.fis || {}, pad: b.pad || {}, run: b.run || {}, comp: [], cpick: b.cpick || {} };
}
let wkEdit = false, wkCompOpen = false;   // wkCompOpen: abrir directamente con «competición» marcada
function weekSummary(wp, autoRun) {
  const out = [], run = (wp.comp || []).length ? {} : Object.keys(wp.run || {}).length ? wp.run : autoRun || {};
  for (let i = 0; i < 7; i++) {
    const f = wp.fis && i in wp.fis, p = wp.pad && wp.pad[i], r = i in run, c = (wp.comp || []).includes(i); if (!f && !p && !r && !c) continue;
    const parts = [];
    if (c) parts.push(`<b style="color:var(--danger)">🏆 Competición</b>`);
    if (f && !r && !c) { const k = (wp.cpick || {})[i], t = k && !k.startsWith("_") ? (k.endsWith("~plio") ? { title: "Pliometría" } : k.endsWith("~agil") ? { title: "Agilidad" } : (P?.days || []).find((x) => x.key === k)) : null;
      parts.push(`Físico${wp.fis[i] ? ` ${esc(wp.fis[i])} h` : ""}${t ? ` · <b>${esc(String(t.title || "").replace(/^Día \d+\s*·\s*/i, "").split("·")[0].trim())}</b>` : k === "_act" ? " · <b>Activación</b>" : k === "_rec" ? " · <b>Recuperación</b>" : ""}`); }
    if (r) parts.push(`🏃 Carrera${run[i] ? ` ${esc(run[i])} h` : ""}`);
    if (p) parts.push(`Pádel ${p.t === "intenso" ? `<b style="color:var(--danger)">intenso</b>` : p.t === "tecnico" ? "<b>técnico</b>" : ""}${p.h ? ` ${esc(p.h)} h` : ""}`);
    out.push(`<div class="row" style="justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid var(--line)"><b style="min-width:84px">${DOW[i]}</b><span style="text-align:right">${parts.join(" · ")}</span></div>`);
  }
  return out.join("");
}
function myWeekPanel(who, other, curW) {
  const padel = (+(who.program_id) || 1) === 1;
  const off = wkOff, mon = new Date(mondayISO(off) + "T12:00:00"), sun = new Date(mon); sun.setDate(mon.getDate() + 6);
  const wkTabs = !(me.is_admin && other) ? "" : `<div class="row" role="group" aria-label="Qué semana" style="gap:6px;margin-bottom:10px;flex-wrap:wrap">
    <button class="btn sm${off === -1 ? "" : " ghost"}" data-wkoff="-1" aria-pressed="${off === -1}">⬅ Semana pasada</button>
    <button class="btn sm${off === 0 ? "" : " ghost"}" data-wkoff="0" aria-pressed="${off === 0}">Esta semana</button>
    <button class="btn sm${off === 1 ? "" : " ghost"}" data-wkoff="1" aria-pressed="${off === 1}">📅 Semana que viene</button></div>`;
  const esta = off === 1 ? "la semana que viene" : off === -1 ? "la semana pasada" : "esta semana";
  const f = (d) => `${d.getDate()} ${["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][d.getMonth()]}`;
  const wp = effWP(who, true, off); realFis(wp, who, P); const has = Object.keys(wp.fis).length || Object.keys(wp.pad).length || Object.keys(wp.run).length;
  const ad = addonOf(who), km = ad?.prog === 7 ? "10 km" : "5 km";
  const runL = ad ? runDayList({ ...who, week_plan: wp }) : [], autoRun = ad ? Object.fromEntries(runL.map((v) => [v, wp.fis?.[v] || wp.run?.[v] || ""])) : null;
  const head = `${wkTabs}<h3>${off === 1 ? "Semana que viene" : off === -1 ? "Semana pasada" : other ? "Su semana" : "Tu semana"} · del ${f(mon)} al ${f(sun)}</h3>`;
  curW = off === 1 ? (curW % 8) + 1 : off === -1 ? (curW === 1 ? 8 : curW - 1) : curW;
  if (off === -1) return `<div class="panel" style="margin-top:14px">${head}
    <p class="muted" style="font-size:13px;margin:4px 0 0">Semana ${wkLabel(curW)} del plan. Abajo ${other ? "tienes lo que le tocó" : "tienes lo que te tocó"}: cada sesión con ✓ si se marcó como hecha y, en cada ejercicio, «✓ Hecho» o «Sin marcar». Úsalo para no repetir ejercicios.</p>
    ${(wp.comp || []).length ? `<div class="label" style="color:var(--danger);margin-top:8px">🏆 Fue semana de competición</div>` : ""}
    <div style="margin-top:8px;font-size:15px">${weekSummary(wp, autoRun)}</div></div>`;
  const sub = `<p class="muted" style="font-size:13px;margin:4px 0 0">${wp.thisWeek ? (other ? `Cambiada para ${esta}.` : `Cambiada para ${esta}.`) : has ? (other ? `Su semana habitual (no la ha cambiado para ${esta}).` : `Tu semana habitual. Si ${esta} es distinta, cámbiala.`) : (other ? "Todavía no ha puesto sus días." : "Pon tus días de esta semana para colocar bien tu plan.")} Se aplica a la semana ${wkLabel(curW)} del plan.</p>`;
  const monday = !off && todayDow() === 0 && !wp.thisWeek;
  if (!wkEdit) return `<div class="panel" style="margin-top:14px${monday ? ";border:2px solid var(--ball-deep)" : ""}">${monday ? `<div class="label" style="color:var(--ball-deep)">Es lunes · revisa ${other ? "su" : "tu"} semana</div>` : ""}${head}${sub}
    ${(wp.comp || []).length ? `<div class="label" style="color:var(--danger);margin-top:8px">🏆 Semana de competición</div>` : ""}
    <div style="margin-top:8px;font-size:15px">${weekSummary(wp, autoRun)}</div>${ad ? `<p class="muted" style="font-size:13px;margin:6px 0 0">🏃 Carrera ${km}: después de 2 días seguidos de físico, el 3.º es carrera; el sábado también.</p>` : ""}
    <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap">${(wp.comp || []).length ? "" : `<button class="btn sm" data-wkedit="1" data-wkcomp="1" style="background:var(--danger);border-color:var(--danger);color:#fff">🏆 Semana de competición</button>`}<button class="btn sm" data-wkedit="1">${other ? (has ? "Cambiar su semana" : `Poner sus días de ${esta}`) : has ? "Cambiar mi semana" : "Poner mis días"}</button>${wp.thisWeek ? `<button class="btn ghost sm" data-wkreset="1">${other ? "Volver a su semana habitual" : "Volver a mi semana habitual"}</button>` : ""}</div></div>`;
  const chips = (cls, has2) => `<span class="pick days" style="margin-top:6px">${DOW_SHORT.map((d, i) => `<label class="pick-i"><input type="checkbox" class="${cls}" value="${i}" ${has2(i) ? "checked" : ""}> ${d}</label>`).join("")}</span>`;
  const compOn = (wp.comp || []).length > 0 || wkCompOpen;
  return `<div class="panel" style="margin-top:14px">${head}
    <label class="pick-i comp-tg" style="margin-top:10px"><input type="checkbox" id="f-comp" ${compOn ? "checked" : ""}> 🏆 ${off ? "La semana que viene" : "Esta semana"} ${other ? "tiene" : "tengo"} competición</label>
    <div class="field full" id="f-comp-box" style="margin-top:10px" ${compOn ? "" : "hidden"}><span class="label">¿Qué días ${other ? "compite" : "compites"}? (días de partido de la competición)</span>${chips("f-cdia", (i) => (wp.comp || []).includes(i))}
      <span class="muted" style="display:block;font-size:13px;margin-top:8px">Abajo marca los días que ${other ? "puede" : "puedes"} entrenar físico. Esa semana el plan cambia: sesiones cortas para llegar fresco, activación antes de competir y recuperación después.</span></div>
    <div class="field full" style="margin-top:10px"><span class="label" id="f-fis-lbl">${compOn ? `¿Qué días ${other ? "puede" : "puedes"} entrenar físico ${esta}? Marca los días y la hora` : ad ? "Días de entreno (físico y carrera) y hora" : "Días de físico y hora"}</span>${chips("f-fdia", (i) => i in wp.fis)}<div class="wk-rows" id="f-fis-rows">${fisRows(wp.fis)}</div></div>
    ${me.is_admin && other ? `<div class="field full" style="margin-top:12px"><span class="label">¿Qué sesión toca cada día de físico?</span>
        <span class="muted" style="display:block;font-size:12px;margin:2px 0 6px">${compOn ? "«Automática» = sesión corta para llegar fresco." : "«Automática» = la que le toca según su plan. Elige otra si quieres cambiarle el orden de la semana."}</span>
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<div class="row f-cpick-row" data-day="${i}" style="gap:8px;align-items:center;margin-top:6px;${i in wp.fis && !(wp.comp || []).includes(i) ? "" : "display:none"}"><b style="min-width:90px">${DOW[i]}</b>
          <select class="f-cpick" data-day="${i}" style="flex:1;font-size:16px">${[["", "Automática"], ...((P?.days || []).flatMap((x) => planProg === 1 && x.key === "agil" ? [["agil~plio", "Pliometría"], ["agil~agil", "Agilidad"]] : [[x.key, String(x.title || x.key).replace(/^Día \d+\s*·\s*/i, "")]])), ...(compOn ? [["_act", "Activación pre-competición"], ["_rec", "Recuperación"]] : [])].map(([v, t]) => `<option value="${esc(v)}" ${(wp.cpick || {})[i] === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>`).join("")}</div>` : ""}
    ${padel ? `<div class="field full" style="margin-top:12px"><span class="label">Días de pádel: tipo de partido y hora</span>${chips("f-pdia", (i) => i in wp.pad)}<div class="wk-rows" id="f-pad-rows">${padRows(wp.pad)}</div>
      <span class="muted" style="display:block;font-size:13px;margin-top:8px"><b>Técnico:</b> clase, entreno o partido suave. <b>Intenso:</b> partido de competición o muy exigente.</span></div>` : ""}
    ${ad && !compOn ? `<p class="muted" style="font-size:13px;margin:8px 0 0">🏃 Marca todos tus días de entreno. Después de 2 días seguidos de físico, el 3.º será carrera ${km}; el sábado también.</p>` : ""}
    <div class="row" style="margin-top:14px;gap:8px"><button class="btn" data-wksave="1">Guardar ${esta}</button><button class="btn ghost" data-wkcancel="1">Cancelar</button></div>
    <p class="muted" style="font-size:13px;margin:8px 0 0">${other ? `Solo cambia ${esta}. Su semana habitual se cambia en su ficha → Editar datos.` : `Solo cambia ${esta}. Tu semana habitual sigue en Perfil → Mis datos.`}</p></div>`;
}
async function saveMyWeek(reset) {
  const who = me.is_admin && viewAs ? viewAs : me;
  const base = who.week_plan || {}, weeks = { ...(base.weeks || {}) }, mon = mondayISO(wkOff);
  if (!reset && $("#f-comp")?.checked && !document.querySelector(".f-cdia:checked")) throw new Error("Marca qué días compites");
  if (reset) delete weeks[mon]; else weeks[mon] = readWeek();
  const plan = { fis: base.fis || {}, pad: base.pad || {} }; if (base.run) plan.run = base.run; if (base.home) plan.home = base.home; const pw = pruneWeeks(weeks); if (Object.keys(pw).length) plan.weeks = pw;
  await rpc("save_week_plan", { p_user: who.id, p_plan: plan });
  who.week_plan = plan; const al = athletes.find((x) => x.id === who.id); if (al) al.week_plan = plan; wkEdit = false; wkCompOpen = false; toast(reset ? "Vuelve a la semana habitual" : wkOff ? "Semana que viene guardada" : "Semana guardada"); renderPlan();
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-wkedit],[data-wkcancel],[data-wksave],[data-wkreset],[data-wkoff]"); if (!t) return;
  if (t.dataset.wkoff != null) {   // cambia también la semana del plan que se ve debajo
    const who = me.is_admin && viewAs ? viewAs : me, cw = autoWeek(who, me.is_admin && viewAs ? viewDone : done);
    const o = +t.dataset.wkoff; wkEdit = false; week = o === 1 ? (cw % 8) + 1 : o === -1 ? (cw === 1 ? 8 : cw - 1) : cw; showAllDays = o !== 0; store.set("zb-week", week); return renderPlan();
  }
  if (t.dataset.wkedit) { wkEdit = true; wkCompOpen = !!t.dataset.wkcomp; renderPlan(); if (wkCompOpen) setTimeout(() => $("#f-comp-box")?.scrollIntoView({ behavior: "smooth", block: "center" }), 60); return; }
  if (t.dataset.wkcancel) { wkEdit = false; wkCompOpen = false; return renderPlan(); }
  t.disabled = true;
  try { await saveMyWeek(!!t.dataset.wkreset); } catch (err) { toast(err.message || "No se ha podido guardar"); t.disabled = false; }
});
// Si el entrenador fijó los días en «Días de entreno», la semana muestra esos días (los mismos que el plan)
function realFis(wp, a, pr) {
  if (wp.thisWeek || !a?.schedule || !pr?.days || addonOf(a)) return;
  try { const days = [...new Set(sessionsFor(pr, a, 1).map((d) => dowOf(d, a.schedule)).filter((v) => v >= 0 && v <= 6))];
    if (days.length) wp.fis = Object.fromEntries(days.sort((x, y) => x - y).map((v) => [v, wp.fis?.[v] || ""])); } catch (_) {}
}
function weekPlanHTML(a) {
  const cur = effWP(a, true);
  if (cur.thisWeek) return `<div class="panel"><h3>Su semana · esta semana (cambiada)</h3><div style="margin-top:8px;font-size:15px">${weekSummary(cur, addonOf(a) ? Object.fromEntries(runSplit({ ...a, week_plan: cur }).map((v) => [v, cur.fis?.[v] || ""])) : null)}</div></div>`;
  const wp = effWP(a, false); realFis(wp, a, detail?.prog); if (!Object.keys(wp.fis).length && !Object.keys(wp.pad).length && !Object.keys(wp.run).length) return "";
  const rl = addonOf(a) ? Object.fromEntries(runSplit({ ...a, week_plan: wp }).map((v) => [v, wp.fis?.[v] || ""])) : null;
  return `<div class="panel"><h3>Su semana día a día</h3><div style="margin-top:8px;font-size:15px">${weekSummary(wp, rl)}</div></div>`;
}
function schedHTML() {
  const pr = detail?.prog; if (!pr?.days) return "";
  const sc = detail.sched || {};
  const rot = rotating(pr, { ...detail.a, custom: detail.custom });
  const SDa = sessionsFor(pr, { ...detail.a, custom: detail.custom }, 1).map((d, i) => rot ? { ...d, title: `Sesión ${i + 1} de la semana (va rotando: Fuerza → Explosividad → Agilidad)` } : d);
  const used = {}; SDa.forEach((d) => { const v = dowOf(d, sc); if (v >= 0) used[v] = (used[v] || 0) + 1; });
  const rest = DOW.filter((_, i) => !used[i]);
  return `<div class="panel"><h3>Días de entreno</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">Elige qué día de la semana hace cada sesión. Puedes poner días seguidos y el descanso donde quieras.</p>
    ${SDa.map((d) => { const v = dowOf(d, sc); return `<div style="margin-top:10px"><b style="font-size:14px">${esc(d.title)}</b>
      <div class="weeks" style="grid-template-columns:repeat(7,minmax(0,1fr));margin-top:6px">${DOW_SHORT.map((n, i) => `<button class="wk" data-sched="${esc(d.schedKey || d.key)}|${i}" aria-pressed="${i === v}" aria-label="${esc(d.title)}: ${DOW[i]}">${n}</button>`).join("")}</div></div>`; }).join("")}
    ${Object.values(used).some((n) => n > 1) ? `<div class="banner" style="margin-top:10px">Hay dos sesiones el mismo día. Se verán juntas ese día.</div>` : ""}
    <p class="muted" style="font-size:13px;margin:10px 0 0">Descanso: ${rest.length ? rest.join(", ") : "ningún día"}.</p>
    <div class="row" style="margin-top:12px"><button class="btn" id="saveSched">Guardar días</button><button class="btn ghost sm" id="resetSched">Volver a los días del programa</button></div>
    <div id="schedMsg" class="err"></div></div>`;
}
async function renderAthlete() {
  const a = athletes.find((x) => x.id === openId); if (!a) { openId = null; return renderAthletes(); }
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando ficha…</p>`;
  let r, s;
  let prog = null;
  try { [r, s, prog] = await Promise.all([fetchRecords(a.id), doneRowsFor(a.id, a), loadProgram(a.program_id || 1).catch(() => null)]); }
  catch (e) { $("#app").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (tab !== "atletas" || openId !== a.id) return;
  if (!detail || detail.a.id !== a.id || !detail.sched) detail = { a, sched: { ...(a.schedule || {}) }, custom: JSON.parse(JSON.stringify(a.custom || {})), open: new Set() };
  detail = { ...detail, a, loads: r.l, tests: r.t, prog };
  if (!viewAs || viewAs.id !== a.id) viewKey = "";
  viewAs = a; viewDone = {}; s.forEach((x) => (viewDone[`${x.week}-${x.day}`] = true));
  const t = todayISO();
  $("#app").innerHTML = `
  <button class="back" id="back">← Volver a atletas</button>
  <button class="btn ghost sm" style="margin:6px 0 4px" data-report-one="${esc(a.id)}" data-from-detail="1">📊 Resumen del mes de ${esc(a.name.split(" ")[0])}</button>
  <div class="row" style="gap:12px;margin-top:6px">${avatarHTML(a)}
    <div style="min-width:0;flex:1"><h2 style="margin:0">${esc(a.name)}</h2>${accessPill(a)} <span class="muted" style="font-size:13px">${esc(a.level)}${(a.program_id || 1) === 1 ? ` · ${esc(a.side)}` : ""}</span></div></div>
  <div class="stats">
    <div class="stat"><div class="label">Edad</div><div class="v">${a.age ?? "—"}<small>años</small></div></div>
    <div class="stat"><div class="label">Altura</div><div class="v">${a.height_cm ?? "—"}<small>cm</small></div></div>
    <div class="stat"><div class="label">Peso</div><div class="v">${a.weight_kg ?? "—"}<small>kg</small></div></div>
    <div class="stat"><div class="label">IMC</div><div class="v">${imc(a)}</div></div>
  </div>
  <div class="banner">Sesiones hechas: <b>${detail.prog?.days ? ((c) => `${c[0]} de ${c[1]}`)(doneCount(detail.prog, { ...detail.a, custom: detail.custom }, Object.fromEntries(s.map((x) => [`${x.week}-${x.day}`, true])))) : `${s.length} de 24`}</b>${a.phone ? ` · Móvil: <b>${esc(a.phone)}</b>` : ""} · Alta: ${fmtDate(a.created_at)}</div>
  ${healthHTML(a)}
  ${a.notes ? `<div class="banner"><b>Notas:</b> ${esc(a.notes)}</div>` : ""}

  <div class="panel"><h3>Programa</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">El atleta solo ve el programa que elijas aquí. Sus sesiones hechas, cargas y tests se conservan.</p>
    <div class="chips">${Object.entries(PROGRAMS).map(([id, n]) => `<button class="chip" data-ath-prog="${id}" aria-pressed="${+id === (a.program_id || 1)}">${esc(n)}</button>`).join("")}</div>
    <div id="progMsg" class="err"></div></div>

  ${customHTML()}

  ${schedHTML()}

  <div class="panel"><h3>Acceso al plan</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">Activa el plan cuando te pague. Al pasar la fecha se bloquea solo.</p>
    <div class="grid2">
      <label class="field"><span class="label">Estado</span><select id="ac-on"><option value="1" ${a.active ? "selected" : ""}>Activo</option><option value="0" ${a.active ? "" : "selected"}>Bloqueado</option></select></label>
      <label class="field"><span class="label">Pagado hasta</span><input id="ac-until" type="date" value="${esc(a.paid_until ?? "")}" min="${addDays(t, -30)}"></label>
    </div>
    <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-plus="30">+1 mes</button><button class="btn ghost sm" data-plus="61">+2 meses</button><button class="btn ghost sm" data-plus="91">+3 meses</button></div>
    <div class="row" style="margin-top:12px"><button class="btn" id="saveAccess">Guardar acceso</button></div><div id="acMsg" class="err"></div></div>

  ${P ? recordsHTML(detail.loads, detail.tests, a.weight_kg) : ""}

  <div class="panel"><h3>Editar datos</h3><div style="margin-top:12px">${athleteFields(a, P?.levels || LEVELS_DEFAULT, a.program_id || 1)}</div>
    <div class="row" style="margin-top:14px"><button class="btn" id="saveEdit">Guardar cambios</button></div><div id="editMsg" class="err"></div></div>

  <div class="panel"><h3>PIN y cuenta</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 10px">Si ha olvidado el PIN y no tiene código de recuperación, ponle uno nuevo y díselo en persona.</p>
    <div class="grid2"><label class="field"><span class="label">PIN nuevo</span><input id="rp-pin" type="password" inputmode="numeric" maxlength="4"></label></div>
    <div class="row" style="margin-top:12px;justify-content:space-between"><button class="btn ghost" id="resetPin">Poner PIN nuevo</button>
    <span id="delZone"><button class="btn danger sm" id="askDel">Borrar atleta</button></span></div><div id="rpMsg" class="err"></div></div>`;
}

// =====================================================================
//  ENTRENADOR: ERRORES Y COPIAS
// =====================================================================
async function renderErrors() {
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando…</p>`;
  let errs = [], backs = [];
  try {
    [errs, backs] = await Promise.all([
      q(sb.from("error_log").select("id,at,kind,message,detail").order("at", { ascending: false }).limit(50)),
      q(sb.from("backups").select("id,created_at,size_kb").order("created_at", { ascending: false })),
    ]);
  } catch (e) { $("#app").innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  if (tab !== "errores") return;
  $("#app").innerHTML = `
  <div class="panel"><h3>Errores de la app</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 0">Se guardan 90 días. Te llega un aviso al móvil la primera vez que aparece cada error.</p>
    <div class="row" style="margin:12px 0"><button class="btn ghost sm" id="testErr">Enviar error de prueba</button>${errs.length ? `<button class="btn ghost sm" id="clearErr">Borrar todos</button>` : ""}</div>
    ${errs.length ? errs.map((e) => `<div class="errrow"><b>${esc(e.message)}</b><br><small>${esc(e.kind)} · ${esc(new Date(e.at).toLocaleString("es-ES"))}</small>${e.detail ? `<details><summary><small>Detalle</small></summary><pre style="white-space:pre-wrap;font-size:12px">${esc(e.detail)}</pre></details>` : ""}</div>`).join("") : `<div class="empty">Sin errores. Todo en orden.</div>`}
  </div>
  <div class="panel"><h3>Copias de seguridad</h3>
    <p class="muted" style="font-size:14px;margin:4px 0 0">Se hace una cada lunes y se guardan las 8 últimas. No incluyen PINs.</p>
    <div class="row" style="margin:12px 0"><button class="btn ghost sm" id="backupNow">Hacer copia ahora</button></div>
    ${backs.length ? backs.map((b) => `<div class="errrow row" style="justify-content:space-between"><span>${esc(new Date(b.created_at).toLocaleString("es-ES"))} · ${esc(b.size_kb)} KB</span><button class="btn ghost sm" data-backup="${esc(b.id)}">Descargar</button></div>`).join("") : `<div class="empty">Todavía no hay copias.</div>`}
  </div>`;
}


// =====================================================================
//  ENTRENADOR: EDITAR EL PLAN (ejercicios, series, repeticiones, vídeos)
// =====================================================================
let ED = null, edDirty = false, edProg = 1;
const edOpen = new Set(["s-day-0"]);
const clone = (o) => JSON.parse(JSON.stringify(o));
const getAt = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
function setAt(o, p, v) { const ks = p.split("."); const last = ks.pop(); const t = ks.reduce((a, k) => a[k], o); t[last] = v; }
// Columnas de cada tipo de lista: [etiqueta, posición en la fila]
const COLS = {
  day: [["Ejercicio", 0], ["Indicación técnica", 1], ["Unidad (ej.: por lado)", 2], ["Vídeo: enlace de YouTube o palabras para buscar", 3]],
  row: [["Ejercicio", 0], ["Series / reps / tiempo (ej.: 3×8)", 1], ["Indicación técnica", 3], ["Vídeo: enlace de YouTube o palabras para buscar", 2]],
};
const TPL = { day: () => ["Nuevo ejercicio", "", "", ""], row: () => ["Nuevo ejercicio", "3×8", "", ""] };
const inp = (path, val, label, wide) => `<label class="field ${wide ? "full" : ""}"><span class="label">${esc(label)}</span><input data-ed="${esc(path)}" value="${esc(val ?? "")}" maxlength="${wide ? 300 : 120}"></label>`;
const area = (path, val, label) => `<label class="field full"><span class="label">${esc(label)}</span><textarea data-ed="${esc(path)}" rows="2" maxlength="400" style="width:100%;border:1px solid var(--line);border-radius:9px;padding:10px 11px;font:inherit;font-size:16px;background:var(--bg);color:var(--fg)">${esc(val ?? "")}</textarea></label>`;
function edList(path, type) {
  const arr = getAt(ED, path) || [];
  return `<div class="edlist">${arr.map((r, i) => `<div class="edrow">
      <div class="row" style="justify-content:space-between"><b>${i + 1}. ${esc(r[0] || "Ejercicio")}</b>
      <span class="row" style="gap:4px"><button class="btn ghost sm" data-ed-mv="${path}|${i}|-1" aria-label="Subir" ${i ? "" : "disabled"}>↑</button><button class="btn ghost sm" data-ed-mv="${path}|${i}|1" aria-label="Bajar" ${i < arr.length - 1 ? "" : "disabled"}>↓</button><button class="btn danger sm" data-ed-del="${path}.${i}" aria-label="Quitar">✕</button></span></div>
      <div class="grid2" style="margin-top:8px">${COLS[type].map(([l, c]) => inp(`${path}.${i}.${c}`, r[c], l, !(type === "row" && c === 1) && !(type === "day" && c === 2))).join("")}</div></div>`).join("")}
    <button class="btn ghost sm" data-ed-add="${path}|${type}" style="margin-top:8px">+ Añadir ejercicio</button></div>`;
}
const sec = (id, title, body) => `<details class="panel" data-sec="${id}" ${edOpen.has(id) ? "open" : ""}><summary><h3 style="display:inline">${esc(title)}</h3></summary><div style="margin-top:12px">${body}</div></details>`;
function edBlocks(path) {
  const blocks = getAt(ED, path) || [];
  return blocks.map((b, bi) => `<div class="edblock"><div class="row" style="justify-content:space-between;align-items:flex-end">${inp(`${path}.${bi}.sec`, b.sec, "Nombre del bloque")}<button class="btn danger sm" data-ed-del="${path}.${bi}">Quitar bloque</button></div>${edList(`${path}.${bi}.rows`, "row")}</div>`).join("") +
    `<button class="btn ghost sm" data-ed-addblock="${path}" style="margin-top:10px">+ Añadir bloque</button>`;
}
const cellInput = (path, val, w, max) => `<input data-ed="${path}" value="${esc(val)}" maxlength="${max}" style="width:${w}px;border:1px solid var(--line);border-radius:7px;padding:6px;font-size:14px;background:var(--bg);color:var(--fg)">`;
async function renderEditor() {
  if (!ED) {
    $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Cargando programa…</p>`;
    let d = null; try { d = edProg === planProg && P ? P : await loadProgram(edProg); } catch (_) {}
    if (tab !== "editor") return;
    if (!d) { $("#app").innerHTML = `<h2>Editar el plan</h2>${edPicker()}<div class="empty" style="margin-top:12px">No se ha podido cargar este programa. Si es nuevo, revisa que hayas pegado la actualización de la base de datos en Supabase.</div>`; return; }
    ED = clone(d); edDirty = false;
  }
  const LV = ED.levels, PH = ED.phases;
  const days = ED.days.map((d, i) => {
    const dose = `<div class="tbl"><table><thead><tr><th>Fase</th>${LV.map((l) => `<th>${esc(l)}</th>`).join("")}<th>Descanso</th></tr></thead><tbody>${PH.map((p, pi) => `<tr><td><b>${esc(p.name)}</b></td>${LV.map((_, li) => `<td>${cellInput(`dose.${d.key}.${li}.${pi}`, ED.dose[d.key][li][pi], 120, 40)}</td>`).join("")}<td>${cellInput(`rest.${d.key}.${pi}`, ED.rest[d.key][pi], 90, 30)}</td></tr>`).join("")}</tbody></table></div>`;
    const weeksOf = (v) => [1, 2, 3, 4, 5, 6, 7, 8].filter((w) => "ABC"[(w - 1) % 3] === v).map(wkLabel).join(", ");
    return sec(`s-day-${i}`, d.title + (d.extra ? " · para 4–6 días" : ""), `<div class="row" style="justify-content:flex-end;margin-bottom:8px">${ED.days.length > 1 ? `<button class="btn danger sm" data-ed-delday="${i}">Quitar esta sesión</button>` : ""}</div><div class="grid2">${inp(`days.${i}.title`, d.title, "Nombre de la sesión")}${inp(`days.${i}.when`, d.when, "Día de la semana (Lunes, Martes…)")}${area(`days.${i}.note`, d.note, "Nota al final de la sesión")}</div>
      <h3 style="margin-top:14px">Series y repeticiones</h3><p class="muted" style="font-size:13px;margin:4px 0">Formato: «3×8 · RPE 7». Lo que va después del «·» sale como indicación.</p>${dose}
      ${"ABC".split("").map((v) => `<h3 style="margin-top:16px">Rutina ${v} <span class="muted" style="font:500 13px var(--body)">· semanas ${weeksOf(v)}</span></h3>${edList(`days.${i}.ex.${v}`, "day")}`).join("")}`);
  }).join("");
  const addDay = ED.days.length < 10 ? `<div class="panel"><div class="row" style="justify-content:space-between;align-items:center"><span class="muted" style="font-size:14px">${ED.days.length} ${ED.days.length === 1 ? "sesión" : "sesiones"} en este programa · máximo 10</span><button class="btn sm" id="edAddDay">+ Añadir sesión</button></div></div>` : `<div class="banner">Este programa ya tiene 10 sesiones, el máximo.</div>`;
  const phases = sec("s-phases", "Fases del plan", PH.map((p, pi) => `<div class="grid2" style="margin-bottom:10px">${inp(`phases.${pi}.name`, p.name, `Fase ${pi + 1} · semanas ${p.weeks.map(wkLabel).join(", ")}`)}${area(`phases.${pi}.txt`, p.txt, "Explicación")}</div>`).join(""));
  const WS = ED.warmSecs || ["1 · Foam roller", "2 · Movilidad de tobillo", "3 · Movilidad y activación"];
  const warm = sec("s-warm", ED.warmTitle || "Calentamiento", `<h3>${esc(WS[0])}</h3>${edList("warm", "row")}<h3 style="margin-top:16px">${esc(WS[1])}</h3>${edList("ankle", "row")}<h3 style="margin-top:16px">${esc(WS[2])}</h3>${edList("mov", "row")}`);
  const c = ED.competition;
  const comp = sec("s-comp", "Semana de competición", c ? `<div class="grid2">${inp("competition.title", c.title, "Título de la sección")}${area("competition.intro", c.intro, "Explicación")}</div>` +
    c.sessions.map((s, si) => `<div class="edblock" style="border-color:var(--court)"><div class="row" style="justify-content:space-between"><b>Sesión ${si + 1}</b><button class="btn danger sm" data-ed-del="competition.sessions.${si}">Quitar sesión</button></div>
      <div class="grid2">${inp(`competition.sessions.${si}.title`, s.title, "Nombre")}${inp(`competition.sessions.${si}.label`, s.label, "Cuándo y duración")}${area(`competition.sessions.${si}.note`, s.note, "Nota final")}</div>${edBlocks(`competition.sessions.${si}.blocks`)}</div>`).join("") +
    `<button class="btn sm" id="edAddSession" style="margin-top:12px">+ Añadir sesión de competición</button>` : `<button class="btn sm" id="edAddSession">+ Crear sección de competición</button>`);
  const m = ED.matchday;
  const match = m ? sec("s-match", edProg === 2 ? "Día de la prueba" : "Día de partido", `<div class="grid2">${inp("matchday.title", m.title, "Nombre")}${inp("matchday.label", m.label, "Cuándo y duración")}${area("matchday.note", m.note, "Nota final")}</div>${edBlocks("matchday.blocks")}`) : "";
  $("#app").innerHTML = `<h2>Editar el plan</h2>${edPicker()}
    <div class="banner">Estás editando <b>${esc(ED.name || progName(edProg))}</b>. Los cambios llegan a los atletas de este programa en cuanto pulses <b>Guardar cambios</b>. Si te equivocas, puedes deshacer el último guardado.</div>
    ${days}${addDay}${phases}${warm}${comp}${match}
    <div class="panel"><div class="row"><button class="btn ghost sm" id="edUndo">Deshacer último guardado</button></div></div>
    <div class="edbar"><span id="edState">${edDirty ? "Cambios sin guardar" : "Sin cambios"}</span><span class="row"><button class="btn ghost sm" id="edDiscard">Descartar</button><button class="btn sm" id="edSave">Guardar cambios</button></span></div>`;
}
function edPicker() { return `<div class="chips" style="margin:6px 0 12px">${Object.entries(PROGRAMS).map(([id, n]) => `<button class="chip" data-ed-prog="${id}" aria-pressed="${+id === edProg}">${esc(n)}</button>`).join("")}</div>`; }
function edMark() { edDirty = true; const s = $("#edState"); if (s) s.textContent = "Cambios sin guardar"; }
function edValidate() {
  const bad = [];
  const chk = (arr, where) => (arr || []).forEach((r, i) => { const n = String(r[0] || "").trim(); if (n.length < 2) bad.push(`${where}: el ejercicio ${i + 1} no tiene nombre`); });
  ED.days.forEach((d) => "ABC".split("").forEach((v) => chk(d.ex[v], `${d.title} · Rutina ${v}`)));
  chk(ED.warm, "Foam roller"); chk(ED.ankle, "Movilidad de tobillo"); chk(ED.mov, "Movilidad y activación");
  (ED.competition?.sessions || []).forEach((s) => s.blocks.forEach((b) => chk(b.rows, s.title)));
  (ED.matchday?.blocks || []).forEach((b) => chk(b.rows, "Día de partido"));
  if (/[<>]/.test(JSON.stringify(ED))) bad.push("No uses los signos < o >");
  return bad;
}
document.addEventListener("input", (e) => { const p = e.target.dataset && e.target.dataset.ed; if (p && ED && tab === "editor") { setAt(ED, p, e.target.value); edMark(); } });
document.addEventListener("toggle", (e) => { const id = e.target.dataset && e.target.dataset.sec; if (id) e.target.open ? edOpen.add(id) : edOpen.delete(id); }, true);
async function edClick(t) {
  if (t.dataset.edProg) {
    const id = +t.dataset.edProg; if (id === edProg) return true;
    if (edDirty && !confirm("Tienes cambios sin guardar en este programa. ¿Cambiar sin guardar?")) return true;
    edProg = id; ED = null; edDirty = false; renderEditor(); return true;
  }
  if (t.dataset.edAdd) { const [p, type] = t.dataset.edAdd.split("|"); getAt(ED, p).push(TPL[type]()); edMark(); renderEditor(); return true; }
  if (t.id === "edAddDay") {
    if (ED.days.length >= 10) return true;
    const keys = new Set(ED.days.map((d) => d.key)); let n = ED.days.length + 1; while (keys.has("d" + n)) n++;
    const key = "d" + n, used = new Set(ED.days.map((d) => dowDefault(d)));
    const free = [0, 1, 2, 3, 4, 5, 6].find((x) => !used.has(x)) ?? 0;
    const base = ED.days[0].key;
    ED.days.push({ key, title: `Día ${ED.days.length + 1} · Nueva sesión`, c: ["--f-fuerza", "--f-explo", "--f-agil"][ED.days.length % 3], when: DOW[free], note: "", ex: { A: [], B: [], C: [] } });
    ED.dose[key] = clone(ED.dose[base]); ED.rest[key] = clone(ED.rest[base]);
    edOpen.add(`s-day-${ED.days.length - 1}`); edMark(); renderEditor(); toast("Sesión añadida. Ponle nombre, día y ejercicios."); return true;
  }
  if (t.dataset.edDelday) {
    const i = +t.dataset.edDelday, d = ED.days[i]; if (!d || ED.days.length <= 1) return true;
    if (!confirm(`¿Quitar la sesión «${d.title}» de este programa?`)) return true;
    ED.days.splice(i, 1); delete ED.dose[d.key]; delete ED.rest[d.key]; edMark(); renderEditor(); return true;
  }
  if (t.dataset.edAddblock) { getAt(ED, t.dataset.edAddblock).push({ sec: "Nuevo bloque", rows: [] }); edMark(); renderEditor(); return true; }
  if (t.dataset.edDel) { const ks = t.dataset.edDel.split("."); const i = +ks.pop(); const arr = getAt(ED, ks.join(".")); if (!confirm("¿Quitar este elemento?")) return true; arr.splice(i, 1); edMark(); renderEditor(); return true; }
  if (t.dataset.edMv) { const [p, i, d] = t.dataset.edMv.split("|"); const arr = getAt(ED, p); const a = +i, b = a + +d; if (b < 0 || b >= arr.length) return true; [arr[a], arr[b]] = [arr[b], arr[a]]; edMark(); renderEditor(); return true; }
  if (t.id === "edAddSession") {
    if (!ED.competition) ED.competition = { title: "Semana de competición", intro: "Sesiones para las semanas con partidos.", sessions: [] };
    const n = ED.competition.sessions.length + 1;
    ED.competition.sessions.push({ label: `Sesión ${n} · cuándo · duración`, title: "Nueva sesión", blocks: [{ sec: "Calentamiento", rows: [] }, { sec: "Parte principal", rows: [] }], note: "" });
    edOpen.add("s-comp"); edMark(); renderEditor(); return true;
  }
  if (t.id === "edDiscard") { if (edDirty && !confirm("¿Descartar los cambios sin guardar?")) return true; ED = null; renderEditor(); toast("Cambios descartados"); return true; }
  if (t.id === "edSave") {
    const bad = edValidate(); if (bad.length) { toast(bad[0]); return true; }
    t.disabled = true;
    try { await rpc("admin_set_program", { p_data: ED, p_id: edProg }); if (edProg === planProg) P = clone(ED); edDirty = false; toast(`${progName(edProg)} guardado. Tus atletas ya lo ven.`); renderEditor(); }
    finally { t.disabled = false; }
    return true;
  }
  if (t.id === "edUndo") {
    if (edDirty && !confirm("Perderás los cambios sin guardar. ¿Seguir?")) return true;
    if (!confirm("¿Volver al plan que había antes del último guardado?")) return true;
    const d = await rpc("admin_undo_program", { p_id: edProg }); if (!d) { toast("No hay ningún guardado anterior"); return true; }
    if (edProg === planProg) P = d; ED = null; renderEditor(); toast("Plan anterior recuperado"); return true;
  }
  return false;
}

// =====================================================================
//  CLICS
// =====================================================================
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button,[data-tab]"); if (!t) return;
    if (t.dataset.myreport) { myReport = t.dataset.myreport === "1"; return myReport ? renderReportOne(me, true) : renderMyProgress(); }
    if (t.dataset.reportPrint && !me?.is_admin) { document.body.classList.add("printing"); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove("printing"), 500); }, 50); return; }
  try {
    if (t.dataset.auth) return renderAuth(t.dataset.auth);
    if (t.id === "doLogin") return await doLogin(t);
    if (t.id === "doSignup") return await doSignup(t);
    if (t.id === "doForgot") return await doForgot(t);
    if (!me) return;
    if (t.dataset.tab) { openId = null; reportOn = false; reportOne = null; myReport = false; return go(t.dataset.tab); }
    if (t.dataset.addon) { addonView = t.dataset.addon === "1"; return renderPlan(); }
    if (t.dataset.myprog) { t.disabled = true; try { await rpc("set_my_program", { p_program: +t.dataset.myprog }); me = await loadMe(); setModality(); toast(`Actividad: ${progName(myProg())}`); renderProfile(); } catch (err) { toast(err.message); t.disabled = false; } return; }
    if (t.id === "who") { openId = null; return go("perfil"); }

    // Plan
    if (t.dataset.wkclear) {
      const a = viewAs, w = +t.dataset.wkclear; if (!a || !me.is_admin) return;
      if (!confirm(`¿Quitar todo lo marcado por ${a.name.split(" ")[0]} en la semana ${wkLabel(w)}? Las sesiones y los ejercicios de esa semana quedarán sin hacer.`)) return;
      t.disabled = true;
      try {
        await rpc("admin_clear_week", { p_user: a.id, p_week: w, p_prefix: `${a.id}|${planProg}|${w}|` });
        const r = await q(sb.from("profiles").select("ex_checks").eq("id", a.id).maybeSingle()).catch(() => null); a.ex_checks = r?.ex_checks || {}; ckFetched[a.id] = Date.now();
        viewDone = {}; (await doneRowsFor(a.id, a)).forEach((x) => (viewDone[`${x.week}-${x.day}`] = true));
        toast(`Semana ${wkLabel(w)} sin marcar`); return renderPlan();
      } catch (err) { t.disabled = false; toast(/admin_clear_week|function/i.test(err.message || "") ? "Falta ejecutar el SQL nuevo en Supabase" : err.message || "No se ha podido"); return; }
    }
    if (t.dataset.w) { if (!me.is_admin) return; week = +t.dataset.w; store.set("zb-week", week); return renderPlan(); }
    if (t.dataset.dow) { selDow = +t.dataset.dow; showAllDays = false; return renderPlan(); }
    if (t.dataset.alldays) { showAllDays = !showAllDays; return renderPlan(); }
    if (t.dataset.done) {
      const [w, d] = t.dataset.done.split("|"); t.disabled = true;
      let on;
      const fn = d.startsWith("run_") ? "toggle_run_session" : "toggle_session";
      try {
        on = await rpc(fn, { p_week: +w, p_day: d });
        // Marca de la vuelta anterior: el primer toque la borra; el segundo la marca para esta vuelta
        if (!on && staleDone.has(`${w}-${d}`)) { staleDone.delete(`${w}-${d}`); on = await rpc(fn, { p_week: +w, p_day: d }); }
      }
      catch (err) { t.disabled = false; toast(err.message || "No se ha podido marcar la sesión"); return; }
      if (on) done[`${w}-${d}`] = true; else delete done[`${w}-${d}`];
      renderProgress(); return renderPlan();
    }

    // Cargas y tests (mías o del atleta abierto)
    const target = tab === "atletas" && detail ? detail.a.id : me.id;
    const refresh = () => (tab === "atletas" ? renderAthlete() : renderMyProgress());
    if (t.id === "addReg") { t.disabled = true; try { if (await addLoadFor(target)) { toast("Registro guardado"); refresh(); } } catch (err) { $("#regMsg").textContent = err.message; } finally { t.disabled = false; } return; }
    if (t.id === "addTest") { t.disabled = true; try { if (await addTestFor(target)) { toast("Test guardado"); if (target === me.id) me = await loadMe(); else athletes = await q(sb.from("profiles").select("*").order("name")); refresh(); } } catch (err) { $("#testMsg").textContent = err.message; } finally { t.disabled = false; } return; }
    if (t.dataset.delload) { if (!confirm("¿Borrar este registro?")) return; await rpc("delete_load", { p_id: t.dataset.delload }); return refresh(); }
    if (t.dataset.deltest) { if (!confirm("¿Borrar este test?")) return; await rpc("delete_test", { p_id: t.dataset.deltest }); return refresh(); }

    // Perfil
    if (t.id === "saveMe") {
      const f = readFields(); if (f.p_name.length < 2) return ($("#meMsg").textContent = "Escribe tu nombre.");
      t.disabled = true;
      try { await rpc("update_my_profile", { ...f, p_notify: true }); await rpc("save_health_goal", { p_user: me.id, ...readHealth() }); await rpc("save_week_plan", { p_user: me.id, p_plan: weekPlanOut(me.week_plan) }); me = await loadMe(); $("#who").textContent = initials(me.name); toast("Datos guardados"); $("#meMsg").textContent = ""; }
      catch (err) { $("#meMsg").textContent = err.message; } finally { t.disabled = false; }
      return;
    }
    if (t.id === "pushBtn") { t.disabled = true; try { await togglePush(); } finally { t.disabled = false; } return; }
    if (t.id === "newCode") { if (!confirm("El código anterior dejará de servir. ¿Crear uno nuevo?")) return; return showRecovery(false); }
    if (t.id === "chPin") {
      $("#pinBox").innerHTML = `<div class="grid2" style="margin-top:12px"><label class="field"><span class="label">PIN nuevo</span><input id="p1" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password"></label><label class="field"><span class="label">Repite el PIN</span><input id="p2" type="password" inputmode="numeric" maxlength="4" autocomplete="new-password"></label></div><button class="btn" id="savePin" style="margin-top:10px">Guardar PIN</button><div class="err" id="pinMsg"></div>`;
      return;
    }
    if (t.id === "savePin") return await savePin();
    if (t.id === "exportMe") return await exportMine();
    if (t.id === "logout") return await logout();
    if (t.id === "askDelMe") { $("#delZone").innerHTML = `<span class="confirm">Se borrarán tu cuenta y todos tus datos. No se puede deshacer. <button class="btn danger sm" id="doDelMe">Sí, borrar</button><button class="btn ghost sm" id="noDel">No</button></span>`; return; }
    if (t.id === "doDelMe") { await rpc("delete_my_account"); await sb.auth.signOut().catch(() => {}); me = null; renderAuth("login"); toast("Cuenta borrada"); return; }
    if (t.id === "noDel") return tab === "atletas" ? renderAthlete() : renderProfile();

    // Entrenador
    if (!me.is_admin) return;
    if (tab === "editor" && (await edClick(t))) return;
    if (t.dataset.open) { openId = t.dataset.open; detail = null; reportOn = false; return renderAthlete(); }
    if (t.dataset.report) { reportOn = t.dataset.report === "1"; reportOne = null; return renderAthletes(); }
    if (t.dataset.reportOne) {
      if (t.dataset.reportOne === "0") { const back = reportFromDetail; reportOne = null; reportFromDetail = false; if (back) { reportOn = false; openId = back; return renderAthlete(); } return renderAthletes(); }
      reportOne = t.dataset.reportOne; reportOn = true; reportFromDetail = t.dataset.fromDetail ? reportOne : false; openId = null; return renderAthletes();
    }
    if (t.dataset.reportPrint) { document.body.classList.add("printing"); setTimeout(() => { window.print(); setTimeout(() => document.body.classList.remove("printing"), 500); }, 50); return; }
    if (t.dataset.cweek) {
      const cu = JSON.parse(JSON.stringify(detail.custom || {})), w = +t.dataset.cweek;
      if (w) cu.start = startFor(w); else delete cu.start;
      t.disabled = true;
      try { await saveCustom(cu); viewKey = ""; toast(w ? `${detail.a.name.split(" ")[0]} va en la semana ${wkLabel(w)}. Cada lunes pasará a la siguiente.` : "Semana automática por sesiones hechas"); redrawCustom(); }
      catch (err) { $("#cxMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.cadd || t.dataset.caddn) {
      const cu = JSON.parse(JSON.stringify(detail.custom || {}));
      if (t.dataset.cadd === "0") delete cu.addon;
      else if (t.dataset.cadd) cu.addon = { prog: +t.dataset.cadd, n: cu.addon?.n || 2 };
      else if (cu.addon) cu.addon.n = +t.dataset.caddn;
      t.disabled = true;
      try { await saveCustom(cu); toast(cu.addon ? `Carrera ${cu.addon.prog === 6 ? "5" : "10"} km · ${cu.addon.n} día${cu.addon.n > 1 ? "s" : ""} por semana` : "Sin carrera extra"); redrawCustom(); }
      catch (err) { $("#cxMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.cfreq) {
      const cu = JSON.parse(JSON.stringify(detail.custom || {}));
      if (t.dataset.cfreq === "def") delete cu.freq; else cu.freq = +t.dataset.cfreq;
      t.disabled = true;
      try {
        await saveCustom(cu);
        if (detail.a.schedule) { await rpc("admin_set_athlete_schedule", { p_user: detail.a.id, p_schedule: null }); detail.a.schedule = null; detail.sched = {}; }
        athletes = await q(sb.from("profiles").select("*").order("name"));
        toast(cu.freq ? `${cu.freq} días por semana. Los días se han repartido solos; puedes moverlos en Días de entreno.` : (autoFreq(detail.prog, detail.a) ? `Vuelve a los ${autoFreq(detail.prog, detail.a)} días que pidió el atleta.` : "Vuelve a las sesiones del programa."));
        renderAthlete();
      } catch (err) { $("#cxMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.cauto || t.dataset.csets || t.dataset.cq || t.dataset.cr || t.dataset.cs) {
      const cu = JSON.parse(JSON.stringify(detail.custom || {})); cu.swaps ||= {};
      if (t.dataset.cauto) cu.auto = t.dataset.cauto === "1";
      if (t.dataset.csets) cu.sets = t.dataset.csets === "auto" ? undefined : +t.dataset.csets;
      if (t.dataset.cq) cu.swaps[t.dataset.cq] = { skip: true };
      if (t.dataset.cr) delete cu.swaps[t.dataset.cr];
      if (t.dataset.cs) {
        const n = $("#cx-n").value.replace(/[<>]/g, "").trim(); if (n.length < 2) { $("#cxMsg").textContent = "Escribe el nombre del ejercicio."; return; }
        cu.swaps[t.dataset.cs] = { n, c: $("#cx-c").value.replace(/[<>]/g, "").trim(), v: $("#cx-v").value.replace(/[<>]/g, "").trim() };
      }
      t.disabled = true;
      try { await saveCustom(cu); detail.editing = null; toast("Guardado. El atleta ya lo ve."); redrawCustom(); }
      catch (err) { $("#cxMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.cx) { detail.editing = t.dataset.cx; redrawCustom(); $("#cx-n")?.focus(); return; }
    if (t.dataset.cc) { detail.editing = null; redrawCustom(); return; }
    if (t.dataset.sched) {
      const [k, i] = t.dataset.sched.split("|"); detail.sched = { ...(detail.sched || {}), [k]: +i };
      const box = t.closest(".panel"); box.outerHTML = schedHTML(); return;
    }
    if (t.id === "saveSched" || t.id === "resetSched") {
      const reset = t.id === "resetSched";
      if (reset && !confirm("¿Volver a los días que marca el programa?")) return;
      t.disabled = true;
      try {
        await rpc("admin_set_athlete_schedule", { p_user: detail.a.id, p_schedule: reset ? null : detail.sched });
        if (!reset) {   // que «Su semana» y la ficha digan los mismos días que aquí
          const pr = detail.prog, sc = detail.sched || {}, wp0 = detail.a.week_plan || {};
          const days = [...new Set(sessionsFor(pr, { ...detail.a, custom: detail.custom }, 1).map((d) => dowOf(d, sc)).filter((v) => v >= 0 && v <= 6))].sort((x, y) => x - y);
          if (days.length) { const plan = { ...wp0, fis: Object.fromEntries(days.map((v) => [v, wp0.fis?.[v] || ""])) }; await rpc("save_week_plan", { p_user: detail.a.id, p_plan: plan }); }
        }
        athletes = await q(sb.from("profiles").select("*").order("name"));
        detail.sched = reset ? {} : detail.sched; toast(reset ? "Días del programa recuperados" : "Días guardados. El atleta ya los ve."); renderAthlete();
      } catch (err) { $("#schedMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.athProg) {
      const id = +t.dataset.athProg, a = detail.a; if (id === (a.program_id || 1)) return;
      if (!confirm(`¿Cambiar a ${a.name} al programa ${progName(id)}?`)) return;
      t.disabled = true;
      try { await rpc("admin_set_athlete_program", { p_user: a.id, p_program: id }); athletes = await q(sb.from("profiles").select("*").order("name")); toast(`Programa cambiado a ${progName(id)}`); renderAthlete(); }
      catch (err) { $("#progMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.dataset.planGeneral) { lastViewed = viewAs; viewAs = null; viewKey = ""; return renderPlan(); }
    if (t.dataset.ficha) { openId = t.dataset.ficha; detail = null; return go("atletas"); }
    if (t.dataset.planAth) { const a = athletes.find((x) => x.id === t.dataset.planAth); if (a) { viewAs = a; viewDone = {}; try { (await doneRowsFor(a.id, a)).forEach((r) => (viewDone[`${r.week}-${r.day}`] = true)); } catch (_) {} } viewKey = ""; return renderPlan(); }
    if (t.dataset.planProg) { if (viewAs) lastViewed = viewAs; viewAs = null; viewKey = ""; const id = +t.dataset.planProg; t.disabled = true; const d = await loadProgram(id); if (!d) { t.disabled = false; return toast("Ese programa todavía no existe en la base de datos"); } planProg = id; P = d; renderTabs(); return renderPlan(); }
    if (t.dataset.compProg) { const id = +t.dataset.compProg; t.disabled = true; const d = await loadProgram(id); if (!d) { t.disabled = false; return toast("Ese programa todavía no existe en la base de datos"); } planProg = id; P = d; renderTabs(); return renderCompetition(); }
    if (t.id === "back") { openId = null; detail = null; return renderAthletes(); }
    if (t.dataset.plus) {
      const cur = $("#ac-until").value; const base = cur && cur > todayISO() ? cur : todayISO();
      $("#ac-until").value = addDays(base, +t.dataset.plus); $("#ac-on").value = "1"; return;
    }
    if (t.id === "saveAccess") {
      const a = detail.a; const on = $("#ac-on").value === "1"; const until = $("#ac-until").value || null;
      t.disabled = true;
      try {
        await rpc("admin_set_access", { p_user: a.id, p_active: on, p_paid_until: until });
        if (on && !a.active) callFn("notify", { action: "activated", user_id: a.id }).catch(() => {});
        if (on && !a.active && !(detail.custom || {}).start) await saveCustom({ ...(detail.custom || {}), start: startFor(1) }).catch(() => {});   // al activarlo empieza su 1A esta semana
        athletes = await q(sb.from("profiles").select("*").order("name")); toast("Acceso guardado"); renderAthlete();
      } catch (err) { $("#acMsg").textContent = err.message; t.disabled = false; }
      return;
    }
    if (t.id === "saveEdit") {
      const f = readFields(); if (f.p_name.length < 2) return ($("#editMsg").textContent = "El nombre no puede quedar vacío.");
      try { await rpc("admin_update_athlete", { p_user: detail.a.id, ...f }); await rpc("save_health_goal", { p_user: detail.a.id, ...readHealth() }); const wpN = weekPlanOut(detail.a.week_plan); await rpc("save_week_plan", { p_user: detail.a.id, p_plan: wpN });
        const fd = daysOf(wpN?.fis), fd0 = daysOf(detail.a.week_plan?.fis);
        if (detail.a.schedule && fd.length && fd.join() !== fd0.join()) { await rpc("admin_set_athlete_schedule", { p_user: detail.a.id, p_schedule: null }); detail.sched = {}; }   // los días de la ficha mandan
        athletes = await q(sb.from("profiles").select("*").order("name")); toast("Guardado"); renderAthlete(); }
      catch (err) { $("#editMsg").textContent = err.message; }
      return;
    }
    if (t.id === "resetPin") {
      const pin = $("#rp-pin").value.trim(); const m = $("#rpMsg");
      if (!/^\d{4}$/.test(pin)) return (m.textContent = "El PIN tiene que ser de 4 cifras.");
      if (!detail.a.phone) return (m.textContent = "Este atleta no tiene móvil guardado.");
      t.disabled = true;
      try { await callFn("recover", { action: "admin_reset", phone: detail.a.phone, pin }); $("#rp-pin").value = ""; m.textContent = ""; toast("PIN cambiado. Díselo en persona."); }
      catch (err) { m.textContent = err.message; } finally { t.disabled = false; }
      return;
    }
    if (t.id === "askDel") { $("#delZone").innerHTML = `<span class="confirm">¿Seguro? Se borran su cuenta y todos sus datos. <button class="btn danger sm" id="doDel">Sí, borrar</button><button class="btn ghost sm" id="noDel">No</button></span>`; return; }
    if (t.id === "doDel") { await rpc("admin_delete_athlete", { p_user: detail.a.id }); openId = null; detail = null; toast("Atleta borrado"); return renderAthletes(); }
    if (t.id === "testErr") { const id = await rpc("log_error", { p_kind: "prueba", p_message: "Error de prueba " + new Date().toLocaleTimeString("es-ES") }); if (id) await callFn("notify", { action: "error", error_id: id }); toast("Error de prueba enviado"); return renderErrors(); }
    if (t.id === "clearErr") { if (!confirm("¿Borrar todos los errores?")) return; await rpc("clear_errors"); return renderErrors(); }
    if (t.id === "backupNow") { t.disabled = true; await rpc("backup_now"); toast("Copia hecha"); return renderErrors(); }
    if (t.dataset.backup) { const b = await q(sb.from("backups").select("data,created_at").eq("id", t.dataset.backup).single()); return downloadJSON(b.data, `zeben-copia-${String(b.created_at).slice(0, 10)}.json`); }
  } catch (err) {
    t.disabled = false; toast(err.message || friendly(err));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !e.target.closest(".auth")) return;
  const b = $("#doLogin") || $("#doSignup") || $("#doForgot"); if (b) b.click();
});
window.addEventListener("hashchange", () => { if (me) { const h = location.hash.replace("#", ""); if (h && h !== tab) { openId = null; go(h); } } });
window.addEventListener("beforeunload", (e) => { if (tab === "editor" && edDirty) { e.preventDefault(); e.returnValue = ""; } });

// ---------- Inicio ----------
(async function init() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  if (!CONFIG.SUPABASE_URL || !CONFIG.SUPABASE_KEY || !window.supabase) {
    $("#app").innerHTML = `<div class="empty" style="margin-top:24px"><b>Falta conectar la base de datos.</b><br>Envía a Claude la Project URL y la clave anon de Supabase.</div>`;
    return;
  }
  sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT" && me) { me = null; setWatermark(); renderAuth("login", "Tu sesión ha terminado. Vuelve a entrar."); } });
  const { data } = await sb.auth.getSession();
  if (data.session) await start(); else renderAuth("login");
})();

// =====================================================================
//  RELOJ: cuenta atrás para descansos, cronómetro e intervalos (trabajo / descanso por rondas)
// =====================================================================
(() => {
  const st = document.createElement("style");
  st.textContent = `
.tm-fab{position:fixed;right:max(16px,env(safe-area-inset-right));bottom:calc(18px + env(safe-area-inset-bottom));z-index:60;width:58px;height:58px;border-radius:50%;border:0;background:var(--ball);color:var(--ball-ink);font-size:26px;box-shadow:0 6px 18px rgba(0,0,0,.28);cursor:pointer;display:flex;align-items:center;justify-content:center}
.tm-fab.run{width:auto;padding:0 16px;border-radius:999px;font:800 18px var(--body);font-variant-numeric:tabular-nums;gap:6px}
.tm-fab[hidden]{display:none}
.tm-back{position:fixed;inset:0;z-index:70;background:rgba(0,0,0,.45)}
.tm-sheet{position:fixed;left:0;right:0;bottom:0;z-index:71;background:var(--surface,#fff);color:var(--fg);border-radius:20px 20px 0 0;padding:14px max(16px,env(safe-area-inset-left)) calc(18px + env(safe-area-inset-bottom));max-height:92vh;overflow:auto;box-shadow:0 -8px 30px rgba(0,0,0,.25)}
.tm-head{display:flex;justify-content:space-between;align-items:center;gap:10px}
.tm-head h3{margin:0}
.tm-x{border:0;background:transparent;color:var(--fg);font-size:26px;line-height:1;padding:6px 10px;cursor:pointer}
.tm-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:10px 0 6px}
.tm-tabs button{border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:12px;padding:10px 4px;font:700 14px var(--body);cursor:pointer}
.tm-tabs button[aria-pressed="true"]{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.tm-phase{text-align:center;font:800 14px var(--body);letter-spacing:.14em;text-transform:uppercase;margin-top:10px;min-height:1.4em}
.tm-phase.work{color:var(--ball)}.tm-phase.rest{color:#0F7A5A}
.tm-big{text-align:center;font:900 76px/1 var(--display,system-ui);font-variant-numeric:tabular-nums;letter-spacing:-1px;margin:6px 0 10px}
.tm-bar{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin-bottom:12px}.tm-bar span{display:block;height:100%;background:var(--ball);width:0}
.tm-chips{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px}
.tm-chips button{border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:12px;padding:11px 4px;font:700 15px var(--body);cursor:pointer}
.tm-row{display:flex;gap:8px;margin-top:8px}.tm-row .btn{flex:1}
.tm-adj{display:flex;gap:8px;justify-content:center;margin-bottom:10px}.tm-adj button{border:1px solid var(--line);background:transparent;color:var(--fg);border-radius:999px;padding:8px 16px;font:700 15px var(--body);cursor:pointer}
.tm-int{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px}
.tm-set{display:grid;gap:8px;margin-bottom:10px}
.tm-line{display:flex;align-items:center;gap:8px;border:1px solid var(--line);border-radius:14px;padding:8px 10px}
.tm-line .lb{flex:1;font:800 13px var(--body);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.tm-line button{width:44px;height:44px;border-radius:50%;border:1px solid var(--line);background:var(--bg);color:var(--fg);font:800 22px var(--body);cursor:pointer;flex-shrink:0}
.tm-line .val{display:flex;align-items:center;gap:2px}
.tm-line .val input{width:46px;font:800 20px var(--body);padding:8px 2px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);text-align:center}
.tm-line .val span{font:800 18px var(--body)}
.tm-total{text-align:center;font-size:13px;color:var(--muted);margin:2px 0 8px}
.tm-int label{display:flex;flex-direction:column;gap:4px;font:700 12px var(--body);color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.tm-int input{font:700 18px var(--body);padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);width:100%;box-sizing:border-box;text-align:center}
.tm-note{font-size:13px;color:var(--muted);text-align:center;margin:10px 0 0}
.dose-btn{border:0;font:inherit;color:inherit;text-align:right;cursor:pointer}
.dose-clock{display:block;margin-top:4px;font:800 12px var(--body);color:var(--ball-deep)}
.tm-sheet button:focus-visible,.tm-fab:focus-visible,.dose-btn:focus-visible{outline:3px solid var(--fg);outline-offset:2px}`;
  document.head.appendChild(st);

  const T = { mode: "cd", run: false, end: 0, left: 60000, total: 60000, chStart: 0, chAcc: 0,
    work: 40, rest: 20, rounds: 8, round: 1, phase: "work", open: false, lastBeep: -1, pre: 0 };
  let wake = null, tick = null;
  const fmt = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(t / 60), s = t % 60; return `${m}:${String(s).padStart(2, "0")}`; };
  const fmtUp = (ms) => { const t = Math.floor(ms / 1000), m = Math.floor(t / 60), s = t % 60, d = Math.floor((ms % 1000) / 100); return `${m}:${String(s).padStart(2, "0")}.${d}`; };
  // Sonido con elementos <audio> (lo que mejor funciona en iPhone, también como app en la pantalla de inicio).
  // Cada sonido se "desbloquea" la primera vez dentro de un toque; después puede sonar desde el reloj.
  const SND = {"s": "data:audio/wav;base64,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", "g": "data:audio/wav;base64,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", "r": "data:audio/wav;base64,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MnMyc6puEEqKIT/3as1Cps6MzozOjM6MzozOjM6MzoxYnqTEFO52GI5BLmcyczJzMnMyczJzMnMyczJz71M5LCsCAtj1r86MzozOjM6MzozOjM6MzoxAlWi6PuOYDTs38l0yczJzMnMyczJzMnMyczJzg12/NhYNveLwudeUzozOjM6MzozOjM6MzozOjGqwgNitArYsYlQyczJzMnMyczJzMnMyczJzwmYVQfYXk+0qxOqdzozOjM6MzozOjM6MzozOjLOm583B9woihkoSbzJzMnMyczJzMnMyczJzpW8wS8AieviZzlanzozOjM6MzozOjM6MzozOjE2desPb7D4XZ0AoZjJzMnMyczJzMnMyczJzMnMHVWotZgM12RGxGo3OjM6MzozOjM6MzozOjECURLkH4l4MDjbjXDJzMnMyczJzMnMyczJzMnORXuw3UQ714xO72JXOjM6MzozOjM6MzozOjM6MTq9N13IBhStKUzJzMnMyczJzMnMyczJzMnPHZztCLhnN7lTF9Z7OjM6MzozOjM6MzozOjM6MoKW4zIb21CBmSRZuMnMyczJzMnMyczJzMnOfcE9M9SO1+cnPaqjOjM6MzozOjM6MzozOjM6MRJxRwqLrBRZAPyFlMnMyczJzMnMyczJzMnMycx5Wmy6hBGraLrIRjs6MzozOjM6MzozOjM6MQZMiuNDgIwvhNNJbMnMyczJzMnMyczJzMnMyc59fGDmLDyzlOLzals6MzozOjM6MzozOjM6MzowzrhrWNwBSKjBSMnMyczJzMnMyczJzMnMyc8toYUNmGgfwf8YCoM6MzozOjM6MzozOjM6MzoyOpIrLTPWeH0RIGG0yczJzMnMyczJzMnMyc5hxbU0pJfD6+dCAqc6MzozOjM6MzozOjM6Mzow8mynBaerNFBc+GWQyczJzMnMyczJzMnMyczJzNFfML9wFnttMswmPzozOjM6MzozOjM6MzoxEkgC3mt/pCbMzwFoyczJzMnMyczJzMnMyczJzrGBDOsQQZOZdvd2XzozOjM6MzozOjM6MzozOjBqt59T9/h8pFlEyczJzMnMyczJzMnMyczJzzWmFRJ0bQfGqxw+hzozOjM6MzozOjM6MzozOjH2jXMoR9GceIkcabDJzMnMyczJzMnMyczJzj3KKTl4mK/wq0peqzozOjM6MzozOjM6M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", "e": "data:audio/wav;base64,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zozOjM6MWLsoAc1GMnMyczJzMnMycw5LygWqv86MzozOjM6MzoyorkbzyDkyczJzMnMyczJzhVemE9zMq43OjM6MzozOjG2ideVvLM5sMnMyczJzMnN+Y2YhWNrimM6MzozOjM6Mu5bM19UeSmEyczJzMnMyc+Vu9S4K6K+kzozOjM6MzozOjFzKDhE4VTJzMnMyczJzMnNAPOD1ALHOjM6MzozOjM6MO70vA6tIMnMyczJzMnMyczNJwwPFvc6MzozOjM6Mzox6sEz1szsyczJzMnMyczJzu1WiEerKzozOjM6MzozOjC6kd+dlLm9uMnMyczJzMnPHYWcfXNg1l86MzozOjM6MZ5jG2dQgAWMyczJzMnMyc0Vt/iwI5u2izozOjM6Mzow3jU3MEhMDVzJzMnMyczJzMnNUOtrzLa/OjM6MzozOjM6MH781BYZKMnMyczJzMnMyc1VHvAHiu86MzozOjM6MzoxQslL3nT0yczJzMnMyczJz71OdD/rIzozOjM6MzozOjPGleulbMAxwMnMyczJzMnMOYGcdYtaMlc6MzozOjM6MFprD29IitWQyczJzMnMyc6JrBisH5C+hzozOjM6MzozOjkDOFhXLWDJzMnMyczJzMnNnONTxXK3OjM6MzozOjM6MBsE8B2BMMnMyczJzMnMyc3ZFtv8Bus6MzozOjM6MzowntFj5hT8yczJzMnMyczJzIFKYDQzHzozOjM6MzozOjLenfetPMqdxMnMyczJzMnNSXmcbadTmk86MzozOjM6Mx5vA3c8kZmYyczJzMnMyc/tpDSkH4nSfzozOjM6MzoxpkDTQGReQWjJzMnMyczJzMnN4Ns/vjavOjM6MzozOjM6M7sJCCTdOMnMyczJzMnMyc5RDsP0iuM6MzozOjM6MzowBtl/7a0EyczJzMnMyczJzTlCSCx/FzozOjM6MzozOjICpge1BNDJzMnMyczJzMnOTXGUZctJEks6MzozOjM6MfJ2+38smFGgyczJzMnMyc1FoEycH4LudzozOjM6MzowIkirSHBlTXDJzMnMyczJzMnOINMvtwanOjM6MzozOjM6M2cRICwtQMnMyczJzMnMyc7FBqftFts6MzozOjM6Mzozet2X9T0MyczJzMnMyczJzek6MCTTDzozOjM6MzozOjEurhe8yNjJzMnMyczJzMnPRWmMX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"};
  const els = {};
  const el = (k) => { if (!els[k]) { const a = new Audio(SND[k]); a.preload = "auto"; a.setAttribute("playsinline", ""); els[k] = a; } return els[k]; };
  const unlocked = {};
  const audio = (skip) => {
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (_) {}
    for (const k of Object.keys(SND)) {
      if (unlocked[k] || k === skip) continue;
      try { const a = el(k); a.muted = true; const pr = a.play(); const done = () => { a.pause(); a.currentTime = 0; a.muted = false; unlocked[k] = true; }; if (pr && pr.then) pr.then(done).catch(() => { a.muted = false; }); else done(); } catch (_) {}
    }
  };
  const beep = (f = 880, dur = 0.15) => {
    if (navigator.vibrate) navigator.vibrate(dur > 0.3 ? 400 : 80);
    const k = f === 660 ? "s" : f === 520 ? "r" : f === 990 ? "e" : "g";
    try { const a = el(k); a.muted = false; a.currentTime = 0; const pr = a.play(); if (pr && pr.then) pr.then(() => (unlocked[k] = true)).catch(() => {}); } catch (_) {}
  };
  const keepAwake = async (on) => { try { if (on && "wakeLock" in navigator && !wake) { wake = await navigator.wakeLock.request("screen"); wake.addEventListener?.("release", () => (wake = null)); } if (!on && wake) { await wake.release(); wake = null; } } catch (_) {} };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && T.run) keepAwake(true); });

  const fab = document.createElement("button"); fab.className = "tm-fab"; fab.type = "button"; fab.setAttribute("aria-label", "Abrir el reloj"); fab.textContent = "⏱"; fab.hidden = true;
  document.body.appendChild(fab);
  const root = document.createElement("div"); document.body.appendChild(root);

  // El botón del reloj solo aparece en las pestañas con entrenamientos
  setInterval(() => { const show = !!document.querySelector("article.day") || T.run; fab.hidden = !show || T.open; }, 500);

  function startTick() { clearInterval(tick); tick = setInterval(step, 100); }
  function stop() { T.run = false; T.pre = 0; clearInterval(tick); keepAwake(false); }
  function step() {
    const now = Date.now();
    if (T.pre) {
      const r = T.pre - now;
      if (r > 0) { const s = Math.ceil(r / 1000); if (s !== T.lastBeep) { T.lastBeep = s; beep(660, 0.12); } paint(); return; }
      T.pre = 0; T.lastBeep = -1; beep(1040, 0.45, 0.45);
      if (T.mode === "ch") T.chStart = now; else T.end = now + T.left;
    }
    if (T.mode === "cd" || T.mode === "int") {
      T.left = T.end - now;
      const sec = Math.ceil(T.left / 1000);
      if (sec <= 5 && sec >= 1 && sec !== T.lastBeep) { T.lastBeep = sec; beep(660, 0.12); }
      if (T.left <= 0) {
        if (T.mode === "cd") { beep(990, 0.6, 0.45); stop(); T.left = 0; }
        else {
          if (T.phase === "work" && T.rest > 0 && T.round < T.rounds) { T.phase = "rest"; T.total = T.rest * 1000; }
          else if (T.round < T.rounds) { T.round++; T.phase = "work"; T.total = T.work * 1000; }
          else { beep(990, 0.8, 0.45); stop(); T.left = 0; T.phase = "fin"; render(); return; }
          beep(T.phase === "work" ? 1040 : 520, 0.45, 0.45); T.end = now + T.total; T.left = T.total; T.lastBeep = -1;
        }
      }
    }
    paint();
  }
  function paint() {
    const big = root.querySelector(".tm-big"), bar = root.querySelector(".tm-bar span");
    let txt;
    if (T.pre) txt = String(Math.max(1, Math.ceil((T.pre - Date.now()) / 1000)));
    else if (T.mode === "ch") txt = fmtUp(T.chAcc + (T.run ? Date.now() - T.chStart : 0));
    else txt = fmt(T.left);
    if (big) big.textContent = txt;
    if (bar) bar.style.width = T.mode === "ch" || T.pre ? "0" : `${Math.min(100, 100 - (T.left / T.total) * 100)}%`;
    const ph = root.querySelector(".tm-phase");
    if (ph && T.pre) { ph.className = "tm-phase work"; ph.textContent = "Prepárate"; }
    else if (ph && T.mode !== "int") ph.textContent = "";
    else if (ph && T.mode === "int") { ph.className = "tm-phase " + (T.phase === "rest" ? "rest" : "work"); ph.textContent = T.phase === "fin" ? "¡Terminado!" : `Ronda ${T.round} de ${T.rounds} · ${T.phase === "rest" ? "Descanso" : "Trabajo"}`; }
    if (T.run && !T.open) { fab.classList.add("run"); fab.textContent = `⏱ ${T.pre ? txt : T.mode === "ch" ? fmtUp(T.chAcc + Date.now() - T.chStart).split(".")[0] : fmt(T.left)}`; }
    else { fab.classList.remove("run"); fab.textContent = "⏱"; }
    const go = root.querySelector("[data-tm=go]"); if (go) go.textContent = T.run ? "Pausa" : (T.mode === "ch" ? (T.chAcc ? "Seguir" : "Empezar") : (T.left < T.total && T.left > 0 ? "Seguir" : "Empezar"));
  }
  function setCd(sec) { stop(); T.mode = "cd"; T.total = T.left = sec * 1000; T.lastBeep = -1; render(); }
  function render() {
    if (!T.open) { root.innerHTML = ""; paint(); return; }
    const tab = (m, t) => `<button type="button" data-tm-mode="${m}" aria-pressed="${T.mode === m}">${t}</button>`;
    let body = "";
    if (T.mode === "cd") body = `<div class="tm-chips">${[[30, "30 s"], [45, "45 s"], [60, "1 min"], [90, "1:30"], [120, "2 min"], [180, "3 min"]].map(([v, t]) => `<button type="button" data-tm-set="${v}">${t}</button>`).join("")}</div>
      <div class="tm-adj"><button type="button" data-tm-add="-15">− 15 s</button><button type="button" data-tm-add="15">+ 15 s</button></div>`;
    const mmss = (k, v) => `<span class="val"><input type="number" inputmode="numeric" min="0" max="60" aria-label="Minutos" data-tm-min="${k}" value="${Math.floor(v / 60)}"><span>:</span><input type="number" inputmode="numeric" min="0" max="59" aria-label="Segundos" data-tm-sec="${k}" value="${String(v % 60).padStart(2, "0")}"></span>`;
    const row = (k, lbl, val) => `<div class="tm-line"><span class="lb">${lbl}</span><button type="button" data-tm-step="${k},-1" aria-label="Menos ${lbl}">−</button>${val}<button type="button" data-tm-step="${k},1" aria-label="Más ${lbl}">+</button></div>`;
    if (T.mode === "cd") body += `<div class="tm-set">${row("cd", "A tu medida", mmss("cd", Math.round(T.total / 1000)))}</div>`;
    if (T.mode === "int") body = `<div class="tm-set">${row("work", "Trabajo", mmss("work", T.work))}${row("rest", "Descanso", mmss("rest", T.rest))}${row("rounds", "Rondas", `<span class="val"><input type="number" inputmode="numeric" min="1" max="99" aria-label="Rondas" data-tm-in="rounds" value="${T.rounds}" style="width:60px"></span>`)}</div>
      <p class="tm-total">Total: ${fmt(((T.work + T.rest) * T.rounds - T.rest) * 1000)} · ${T.rounds} ${T.rounds === 1 ? "ronda" : "rondas"} de ${fmt(T.work * 1000)} trabajando${T.rest ? ` y ${fmt(T.rest * 1000)} descansando` : ""}</p>
      <div class="tm-chips">${[[40, 20, 8, "40/20 ×8"], [20, 10, 8, "Tabata"], [60, 0, 10, "EMOM 10"]].map(([w, r, n, t]) => `<button type="button" data-tm-pre="${w},${r},${n}">${t}</button>`).join("")}</div>`;
    root.innerHTML = `<div class="tm-back" data-tm="close"></div><div class="tm-sheet" role="dialog" aria-modal="true" aria-label="Reloj">
      <div class="tm-head"><h3>Reloj</h3><button type="button" class="tm-x" data-tm="close" aria-label="Cerrar">×</button></div>
      <div class="tm-tabs">${tab("cd", "Descanso")}${tab("ch", "Cronómetro")}${tab("int", "Intervalos")}</div>
      <div class="tm-phase"></div><div class="tm-big" aria-live="off">0:00</div>${T.mode === "ch" ? "" : `<div class="tm-bar"><span></span></div>`}
      ${body}
      <div class="tm-row"><button type="button" class="btn" data-tm="go">Empezar</button><button type="button" class="btn ghost" data-tm="reset">Reiniciar</button></div>
      <p class="tm-note">Al empezar cuenta 3 segundos para que te prepares. Suena un pitido en los 5 últimos segundos y al terminar. Puedes cerrar esta ventana: el reloj sigue contando abajo a la derecha.</p></div>`;
    paint();
  }
  function go() {
    audio("s");
    if (T.run && T.pre) { stop(); paint(); return; }
    if (T.run) { if (T.mode === "ch") { T.chAcc += Date.now() - T.chStart; } else T.left = T.end - Date.now(); stop(); paint(); return; }
    let fresh;
    if (T.mode === "ch") { fresh = !T.chAcc; T.chStart = Date.now(); }
    else {
      fresh = (T.mode === "int" && T.phase === "fin") || T.left <= 0 || T.left >= T.total;
      if (T.mode === "int" && fresh) { T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; }
      if (T.mode === "cd" && T.left <= 0) T.left = T.total;
      T.end = Date.now() + T.left; T.lastBeep = -1;
    }
    if (fresh) { T.pre = Date.now() + 3000; T.lastBeep = -1; }
    T.run = true; keepAwake(true); startTick(); if (T.pre) step(); else paint();
  }
  function reset() { stop(); if (T.mode === "ch") T.chAcc = 0; else if (T.mode === "int") { T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; } else T.left = T.total; render(); }
  const openTm = () => { T.open = true; render(); root.querySelector("[data-tm=go]")?.focus(); };
  fab.onclick = openTm;
  // Pulsar el recuadro "Descanso" de una sesión abre el reloj con ese descanso
  const parseRest = (txt) => { const m = String(txt || "").match(/(\d+(?:[.,]\d+)?)\s*(?:[–-]\s*\d+(?:[.,]\d+)?\s*)?(s|seg|min|')/i); if (!m) return 60; const v = parseFloat(m[1].replace(",", ".")); return Math.round(/min|'/i.test(m[2]) ? v * 60 : v); };
  document.addEventListener("click", (e) => {
    const rb = e.target.closest("[data-timer-rest]");
    if (rb) { audio(); if (!T.run) { T.mode = "cd"; T.total = T.left = parseRest(rb.dataset.timerRest) * 1000; T.lastBeep = -1; } openTm(); return; }
    if (!root.contains(e.target)) return;
    const t = e.target.closest("button,[data-tm]"); if (!t) return;
    if (t.dataset.tm === "close") { T.open = false; render(); fab.focus(); return; }
    if (t.dataset.tmMode) { if (T.mode !== t.dataset.tmMode) { stop(); T.mode = t.dataset.tmMode; if (T.mode === "int") { T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; } if (T.mode === "cd") { T.total = T.left = T.total || 60000; } } render(); return; }
    if (t.dataset.tmSet) return setCd(+t.dataset.tmSet);
    if (t.dataset.tmAdd) { const d = +t.dataset.tmAdd * 1000; if (T.run) { T.end = Math.max(Date.now() + 1000, T.end + d); T.total = Math.max(1000, T.total + d); } else { T.left = Math.max(5000, T.left + d); T.total = T.left; } paint(); return; }
    if (t.dataset.tmStep) {
      const [k, dir] = t.dataset.tmStep.split(","), sgn = +dir;
      if (k === "rounds") T.rounds = Math.min(99, Math.max(1, T.rounds + sgn));
      else if (k === "cd") { const v = Math.round(T.total / 1000), st = v >= 120 ? 15 : 5; return setCd(Math.min(3600, Math.max(5, v + sgn * st))); }
      else { const v = T[k], st = v >= 120 ? 15 : 5; T[k] = Math.min(3600, Math.max(k === "rest" ? 0 : 5, v + sgn * st)); }
      stop(); T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; render(); return;
    }
    if (t.dataset.tmPre) { stop(); [T.work, T.rest, T.rounds] = t.dataset.tmPre.split(",").map(Number); T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; render(); return; }
    if (t.dataset.tm === "go") return go();
    if (t.dataset.tm === "reset") return reset();
  });
  document.addEventListener("change", (e) => {
    const ds = e.target.dataset || {};
    if (ds.tmIn === "rounds") { T.rounds = Math.min(99, Math.max(1, Math.round(+e.target.value || 1))); }
    else if (ds.tmMin || ds.tmSec) {
      const k = ds.tmMin || ds.tmSec, box = e.target.closest(".val");
      const m = Math.max(0, Math.round(+box.querySelector("[data-tm-min]").value || 0)), sc = Math.max(0, Math.round(+box.querySelector("[data-tm-sec]").value || 0));
      const v = Math.min(3600, m * 60 + sc);
      if (k === "cd") { stop(); T.mode = "cd"; T.total = T.left = Math.max(5, v) * 1000; T.lastBeep = -1; paint(); return; }
      T[k] = Math.max(k === "rest" ? 0 : 5, v);
    } else return;
    // sin volver a pintar las casillas (para no perder lo que se está escribiendo)
    stop(); T.round = 1; T.phase = "work"; T.total = T.left = T.work * 1000; paint();
    const tot = root.querySelector(".tm-total");
    if (tot) tot.textContent = `Total: ${fmt(((T.work + T.rest) * T.rounds - T.rest) * 1000)} · ${T.rounds} ${T.rounds === 1 ? "ronda" : "rondas"} de ${fmt(T.work * 1000)} trabajando${T.rest ? ` y ${fmt(T.rest * 1000)} descansando` : ""}`;
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && T.open) { T.open = false; render(); } });
})();

// =====================================================================
//  RESUMEN MENSUAL (entrenador): atletas con más de un mes, últimos 30 días
// =====================================================================
let reportOn = false;
(() => { const st = document.createElement("style"); st.textContent = `
.rp-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
.rp-table th,.rp-table td{padding:8px 6px;border-top:1px solid var(--line);text-align:left;vertical-align:top}
.rp-table th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.rp-wrap{overflow-x:auto;margin-top:6px}
.rp-kpis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px}
@media (min-width:560px){.rp-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}}
.rp-k{border:1px solid var(--line);border-radius:12px;padding:10px}
.rp-k .label{font-size:11px}.rp-k b{display:block;font-size:20px;margin-top:2px}.rp-k small{color:var(--muted);font-size:12px}
.rp-up{color:#0F7A5A;font-weight:700}.rp-down{color:var(--danger);font-weight:700}
.rp-alert{margin:4px 0;padding:8px 10px;border-radius:10px;background:rgba(224,21,111,.08);font-size:14px}
.rp-ok{margin:4px 0;padding:8px 10px;border-radius:10px;background:rgba(15,122,90,.09);font-size:14px}
@media print{
  body.printing *{visibility:hidden}
  body.printing #report,body.printing #report *{visibility:visible}
  body.printing #report{position:absolute;left:0;top:0;width:100%;padding:0 12px}
  body.printing .no-print{display:none!important}
  body.printing .panel{break-inside:avoid;page-break-inside:avoid}
}`; document.head.appendChild(st); })();

const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(String(a).slice(0, 10) + "T12:00:00")) / 86400000);
function startOf(a) { return a.custom?.start || (a.created_at ? String(a.created_at).slice(0, 10) : null); }
function antig(d) { const m = Math.floor(d / 30), r = d % 30; return m ? `${m} ${m === 1 ? "mes" : "meses"}${r ? ` y ${r} días` : ""}` : `${d} días`; }
function weekWith(prog, a, D) {
  const cw = calWeek(a); if (cw) return cw;
  if (!prog?.days || !sessionsFor(prog, a, 1).length) return 1;
  let last = 0; for (let w = 1; w <= 8; w++) if (sessionsFor(prog, a, w).some((d) => D[`${w}-${d.key}`])) last = w;
  if (!last) return 1;
  return sessionsFor(prog, a, last).every((d) => D[`${last}-${d.key}`]) ? Math.min(8, last + 1) : last;
}
const pct = (x) => (x == null || !isFinite(x) ? "—" : `${Math.round(x)} %`);
const sign = (x, dec = 1) => (x > 0 ? "+" : "") + (Math.round(x * 10 ** dec) / 10 ** dec).toLocaleString("es-ES");
const trend = (delta, goodUp, unit, dec = 1) => (delta == null || !isFinite(delta) || delta === 0 ? `<span class="muted">sin cambio</span>`
  : goodUp == null ? `<b>${sign(delta, dec)} ${unit}</b>` : `<span class="${(delta > 0) === goodUp ? "rp-up" : "rp-down"}">${sign(delta, dec)} ${unit}</span>`);

// Datos de los atletas del resumen (uno o varios)
async function reportData(list) {
  const ids = list.map((a) => a.id); let S = [], L = [], T = [], progs = {};
  if (ids.length) [S, L, T] = await Promise.all([
    Promise.all([q(sb.from("sessions_done").select("*").in("user_id", ids)), q(sb.from("run_done").select("*").in("user_id", ids)).catch(() => [])]).then(([a, b]) => [...a, ...(b || [])]),
    q(sb.from("loads").select("*").in("user_id", ids).order("day", { ascending: true }).limit(5000)),
    q(sb.from("tests").select("*").in("user_id", ids).order("day", { ascending: true }).limit(2000)),
  ]);
  const pids = [...new Set(list.map((a) => +a.program_id || 1))];
  (await Promise.all(pids.map((id) => (id === planProg && P ? Promise.resolve(P) : loadProgram(id).catch(() => null))))).forEach((p, i) => (progs[pids[i]] = p));
  return { S, L, T, progs };
}
// self = true: el atleta ve el suyo (textos hablándole a él)
function reportRows(list, data, self) {
  const { S, L, T, progs } = data;
  const today = todayISO(), since = addDays(today, -30);
  const dateOf = (r) => String(r.done_at || r.created_at || r.at || "").slice(0, 10);
  return list.map((a) => {
    const prog = progs[+a.program_id || 1], D = {}, mine = S.filter((x) => x.user_id === a.id);
    mine.forEach((x) => (D[`${x.week}-${x.day}`] = true));
    const hasDates = mine.some((x) => dateOf(x));
    const done30 = hasDates ? mine.filter((x) => dateOf(x) >= since).length : null;
    const perWeek = prog?.days ? sessionsFor(prog, a, 1).length : null;
    const exp30 = perWeek ? Math.round((perWeek * 30) / 7) : null;
    const [dn, tot] = prog?.days ? doneCount(prog, a, D) : [mine.length, null];
    const week = prog?.days ? weekWith(prog, a, D) : null;
    const phase = prog?.phases && week ? prog.phases.find((p) => p.weeks.includes(week))?.name : null;
    // Adherencia: con fecha, sesiones del mes / esperadas; sin fecha, sesiones hechas / las que tocaban hasta su semana
    let adh = null;
    if (done30 != null && exp30) adh = Math.min(100, (done30 / exp30) * 100);
    else if (prog?.days && week) { let due = 0, ok = 0; for (let w = 1; w < week; w++) { const sd = sessionsFor(prog, a, w); due += sd.length; ok += sd.filter((d) => D[`${w}-${d.key}`]).length; } if (due) adh = (ok / due) * 100; }
    // Cargas del mes: progreso por ejercicio (primera del mes, o la última antes, contra la última)
    const la = L.filter((x) => x.user_id === a.id && x.kg != null), lm = la.filter((x) => x.day >= since);
    const byEx = {};
    la.forEach((x) => { const k = String(x.exercise || "").trim().toLowerCase(); if (!k) return; (byEx[k] = byEx[k] || { name: x.exercise, rows: [] }).rows.push(x); });
    const prog_ex = Object.values(byEx).map((e) => {
      const inM = e.rows.filter((x) => x.day >= since); if (!inM.length) return null;
      const before = e.rows.filter((x) => x.day < since);
      const first = before.length ? before[before.length - 1] : inM[0], last = inM[inM.length - 1];
      const best = Math.max(...e.rows.map((x) => +x.kg));
      return { name: e.name, from: +first.kg, to: +last.kg, d: +last.kg - +first.kg, best, n: inM.length, rpe: last.rpe };
    }).filter(Boolean).sort((x, y) => y.d - x.d);
    // Tests: el último contra el anterior
    const ta = T.filter((x) => x.user_id === a.id), tl = ta[ta.length - 1], tp = ta[ta.length - 2];
    const dT = (k) => (tl && tp && tl[k] != null && tp[k] != null ? +tl[k] - +tp[k] : null);
    const wNow = tl?.weight ?? a.weight_kg, wPrev = [...ta].reverse().find((x) => x.day < since && x.weight != null)?.weight;
    const wp = effWP(a, true), fisN = Object.keys(wp.fis || {}).length, padN = Object.keys(wp.pad || {}).length, hardN = Object.values(wp.pad || {}).filter((x) => x?.t === "intenso").length;
    const daysLeft = a.paid_until ? daysBetween(today, a.paid_until) : null;
    const alerts = [], good = [];
    const nUp = prog_ex.filter((e) => e.d > 0).length;
    if (adh != null && adh < 60) alerts.push(self ? `Este mes has hecho el ${pct(adh)} de tus sesiones. Si te cuesta, díselo a tu entrenador y ajustamos los días.` : `Cumplimiento bajo (${pct(adh)}). Habla con ${esc(a.name.split(" ")[0])}: quizá bajar a ${Math.max(1, (perWeek || 3) - 1)} días por semana.`);
    else if (adh != null && adh >= 85) good.push(self ? `¡Muy constante! Has hecho el ${pct(adh)} de tus sesiones.` : `Muy constante: ${pct(adh)} de las sesiones.`);
    if (!lm.length) alerts.push(self ? "No has apuntado cargas este mes. Apunta los pesos en Mi progreso para ver cómo mejoras." : "No ha apuntado cargas este mes: pídele que registre los pesos para ver su progreso.");
    if (nUp) good.push(`${self ? "Has subido" : "Sube"} carga en ${nUp} ejercicio${nUp > 1 ? "s" : ""}.`);
    if (prog_ex.length && prog_ex.every((e) => e.d <= 0)) alerts.push(self ? "Tus cargas no han subido este mes. Cuida la técnica y el descanso; si toca, sube un poco." : "Las cargas no suben este mes: revisa técnica, descanso o si toca semana de descarga.");
    if (!ta.length) alerts.push(self ? "Aún no tienes ningún test. Pide a tu entrenador hacer el test (salto, sprint, agilidad y peso)." : "No tiene ningún test: hazle el test (salto, sprint, agilidad y peso) para medir su progreso.");
    else if (tl && tl.day < addDays(today, -45)) alerts.push(`${self ? "Tu último test fue" : "Último test"} hace ${daysBetween(tl.day, today)} días: toca repetirlo.`);
    if (dT("jump") > 0) good.push(`${self ? "Saltas" : "Salta"} más: ${sign(dT("jump"))} cm.`);
    if (dT("sprint") < 0) good.push(`Más rápido en sprint: ${sign(dT("sprint"), 2)} s.`);
    if (dT("agility") < 0) good.push(`Más ágil: ${sign(dT("agility"), 2)} s en el test de agilidad.`);
    if (a.has_injury || (a.injury_zones || []).length) alerts.push(self ? `Tienes marcadas molestias${(a.injury_zones || []).length ? ` en: ${esc(a.injury_zones.join(", "))}` : ""}. Si siguen, coméntalo con tu entrenador.` : `Molestias o lesión${(a.injury_zones || []).length ? `: ${esc(a.injury_zones.join(", "))}` : ""}. Revisa cómo va.`);
    if (daysLeft != null && daysLeft < 0) alerts.push(`${self ? "Tu acceso caducó" : "El acceso caducó"} el ${fmtDate(a.paid_until)}.`);
    else if (daysLeft != null && daysLeft <= 10) alerts.push(self ? `Tu plan caduca en ${daysLeft} días (${fmtDate(a.paid_until)}). Habla con tu entrenador para renovar.` : `El acceso caduca en ${daysLeft} días (${fmtDate(a.paid_until)}): recuérdale renovar.`);
    if (!self && !a.active) alerts.push("Su acceso está desactivado.");
    if (week === 8) alerts.push(self ? "Estás en la última semana del plan. ¡Termina fuerte! Tu entrenador te preparará el siguiente bloque." : "Está en la última semana del plan: prepara el siguiente bloque.");
    const wk = prog?.days ? [1, 2, 3, 4, 5, 6, 7, 8].map((w) => { const sd = sessionsFor(prog, a, w); return { w, plan: sd.length, done: sd.filter((d) => D[`${w}-${d.key}`]).length }; }) : [];
    return { a, prog, wk, la, ta, dn, tot, done30, exp30, adh, week, phase, perWeek, lm, prog_ex, tl, tp, dT, wNow, wPrev, fisN, padN, hardN, daysLeft, alerts, good, days: startOf(a) ? Math.max(0, daysBetween(startOf(a), today)) : 0, hasDates };
  });
}
// Ficha del resumen de un atleta
function reportCard(r, self, solo) {
    const a = r.a;
    const exRows = r.prog_ex.slice(0, solo ? 12 : 6).map((e) => `<tr><td>${esc(e.name)}</td><td>${e.from.toLocaleString("es-ES")} → <b>${e.to.toLocaleString("es-ES")} kg</b></td><td>${trend(e.d, true, "kg")}</td><td>${e.best.toLocaleString("es-ES")} kg</td></tr>`).join("");
    const tRow = (lbl, key, goodUp, unit, dec) => r.tl && r.tl[key] != null ? `<tr><td>${lbl}</td><td><b>${(+r.tl[key]).toLocaleString("es-ES")} ${unit}</b></td><td>${r.tp && r.tp[key] != null ? `${(+r.tp[key]).toLocaleString("es-ES")} ${unit}` : "—"}</td><td>${trend(r.dT(key), goodUp, unit, dec)}</td></tr>` : "";
    const tests = r.tl ? `<div class="rp-wrap"><table class="rp-table"><thead><tr><th>Test</th><th>Último (${fmtDate(r.tl.day)})</th><th>Anterior${r.tp ? ` (${fmtDate(r.tp.day)})` : ""}</th><th>Cambio</th></tr></thead><tbody>
      ${tRow("Salto", "jump", true, "cm", 1)}${tRow("Sprint", "sprint", false, "s", 2)}${tRow("Agilidad", "agility", false, "s", 2)}${tRow("Peso", "weight", null, "kg", 1)}</tbody></table></div>` : `<p class="muted" style="font-size:14px">Sin tests registrados.</p>`;
    return `<div class="panel" style="margin-top:14px">
      <div class="row" style="justify-content:space-between;gap:10px;align-items:flex-start"><div style="min-width:0"><h3 style="margin:0">${esc(a.name)}</h3>
        <div class="muted" style="font-size:13px;margin-top:2px">${esc(progName(a.program_id))}${addonOf(a) ? ` + carrera ${addonOf(a).prog === 7 ? "10" : "5"} km` : ""} · ${esc(a.level || "—")} · ${self ? "llevas" : "lleva"} ${antig(r.days)}</div></div>${self ? "" : accessPill(a)}</div>
      <div class="rp-kpis">
        <div class="rp-k"><div class="label">Cumplimiento</div><b>${pct(r.adh)}</b><small>${r.done30 != null ? `${r.done30} de ~${r.exp30} sesiones en 30 días` : "sesiones hechas de las que tocaban"}</small></div>
        <div class="rp-k"><div class="label">Plan</div><b>${r.week ? `Semana ${wkLabel(r.week)}` : "—"}</b><small>${esc(r.phase || "")}</small></div>
        <div class="rp-k"><div class="label">Sesiones totales</div><b>${r.dn}${r.tot ? ` / ${r.tot}` : ""}</b><small>${r.perWeek ? `${r.perWeek} por semana` : ""}</small></div>
        <div class="rp-k"><div class="label">Cargas del mes</div><b>${r.lm.length}</b><small>${r.prog_ex.length} ejercicio${r.prog_ex.length === 1 ? "" : "s"}</small></div>
      </div>
      <div style="margin-top:10px;font-size:14px;line-height:1.5">
        <b>${self ? "Tus datos" : "Ficha"}:</b> ${a.age ?? "—"} años · ${a.height_cm ?? "—"} cm · ${r.wNow != null ? (+r.wNow).toLocaleString("es-ES") : "—"} kg${r.wPrev != null && r.wNow != null ? ` (${trend(+r.wNow - +r.wPrev, null, "kg")} este mes)` : ""}${a.goal ? ` · Objetivo: ${esc(a.goal)}` : ""}<br>
        <b>${self ? "Tu semana" : "Su semana"}:</b> ${r.fisN ? `${r.fisN} días de físico` : `${a.want_days ?? "—"} días de entreno`}${(+a.program_id || 1) === 1 ? ` · ${r.padN || a.padel_days || 0} de pádel${r.hardN ? ` (${r.hardN} intenso${r.hardN > 1 ? "s" : ""})` : ""}` : ""}
      </div>
      ${chartWeeks(r)}
      ${chartLoads(r)}
      <div class="label" style="margin-top:12px">Progreso de cargas (últimos 30 días)</div>
      ${exRows ? `<div class="rp-wrap"><table class="rp-table"><thead><tr><th>Ejercicio</th><th>Peso</th><th>Cambio</th><th>Mejor marca</th></tr></thead><tbody>${exRows}</tbody></table></div>` : `<p class="muted" style="font-size:14px;margin:6px 0">Sin cargas apuntadas este mes.</p>`}
      <div class="label" style="margin-top:12px">Tests físicos</div>${chartTests(r)}${tests}
      <div class="label" style="margin-top:12px">${self ? "Lo que va bien y lo que puedes mejorar" : "Lo que va bien y a vigilar"}</div>
      ${r.good.map((g) => `<div class="rp-ok">✓ ${g}</div>`).join("")}${r.alerts.map((x) => `<div class="rp-alert">${self ? "→" : "⚠"} ${x}</div>`).join("")}${!r.good.length && !r.alerts.length ? `<p class="muted" style="font-size:14px">Nada destacado este mes.</p>` : ""}
      ${!self && !solo ? `<button class="btn ghost sm no-print" style="margin-top:12px" data-report-one="${esc(a.id)}">Ver solo el de ${esc(a.name.split(" ")[0])} (para enviárselo)</button>` : ""}
    </div>`;
}
const monthTitle = (today) => { const m = new Date(today + "T12:00:00").toLocaleDateString("es-ES", { month: "long", year: "numeric" }); return m.charAt(0).toUpperCase() + m.slice(1); };
// Resumen de UN atleta: lo abre el entrenador desde su ficha o el propio atleta en Mi progreso
async function renderReportOne(a, self) {
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Preparando el resumen…</p>`;
  let rows;
  try { rows = reportRows([a], await reportData([a]), self); } catch (e) { $("#app").innerHTML = `<button class="back" ${self ? `data-myreport="0"` : `data-report-one="0"`}>← Volver</button><div class="empty">${esc(e.message)}</div>`; return; }
  const today = todayISO(), since = addDays(today, -30);
  $("#app").innerHTML = `<div id="report">
    <button class="back no-print" ${self ? `data-myreport="0"` : `data-report-one="0"`}>← Volver</button>
    <div class="row" style="justify-content:space-between;gap:10px;margin-top:6px"><h2 style="margin:0">${self ? "Mi resumen del mes" : "Resumen del mes"}</h2><button class="btn sm no-print" data-report-print="1">Guardar en PDF</button></div>
    <p class="muted" style="margin:4px 0 0;font-size:14px">${esc(monthTitle(today))} · últimos 30 días (${fmtDate(since)} – ${fmtDate(today)})</p>
    ${reportCard(rows[0], self, true)}
    ${self ? "" : `<p class="muted no-print" style="font-size:13px;margin-top:10px">Para enviárselo: pulsa Guardar en PDF, luego Compartir y elige WhatsApp. ${esc(a.name.split(" ")[0])} también lo ve en su app, en Mi progreso.</p>`}
  </div>`;
}
let reportOne = null, myReport = false, reportFromDetail = false;
async function renderReport() {
  if (reportOne) { const a = athletes.find((x) => x.id === reportOne); if (a) return renderReportOne(a, false); reportOne = null; }
  $("#app").innerHTML = `<p class="muted" style="margin-top:24px">Preparando el resumen…</p>`;
  const today = todayISO(), since = addDays(today, -30);
  const all = athletes.filter((a) => !a.is_admin);
  const list = all.filter((a) => { const st = startOf(a); return st && daysBetween(st, today) >= 30; });
  let rows;
  try { rows = reportRows(list, await reportData(list), false); } catch (e) { $("#app").innerHTML = `<button class="back" data-report="0">← Volver a atletas</button><div class="empty">${esc(e.message)}</div>`; return; }
  if (tab !== "atletas" || !reportOn) return;
  const k = rows.filter((r) => r.adh != null), avgAdh = k.length ? k.reduce((t, r) => t + r.adh, 0) / k.length : null;
  const mes = monthTitle(today);
  const card = (r) => reportCard(r, false, false);
  $("#app").innerHTML = `<div id="report">
    <button class="back no-print" data-report="0">← Volver a atletas</button>
    <div class="row" style="justify-content:space-between;gap:10px;margin-top:6px"><h2 style="margin:0">Resumen mensual</h2><button class="btn sm no-print" data-report-print="1">Guardar en PDF</button></div>
    <p class="muted" style="margin:4px 0 0;font-size:14px">${esc(mes)} · últimos 30 días (${fmtDate(since)} – ${fmtDate(today)}) · atletas que llevan más de un mes.</p>
    ${!rows.length ? `<div class="empty" style="margin-top:16px"><b>Todavía ningún atleta lleva más de un mes.</b><br>El resumen aparecerá cuando cumplan 30 días desde que empezaron.</div>` : `
    <div class="panel" style="margin-top:14px"><h3>Visión general</h3>
      <div class="rp-kpis">
        <div class="rp-k"><div class="label">Atletas</div><b>${rows.length}</b><small>de ${all.length} en total</small></div>
        <div class="rp-k"><div class="label">Cumplimiento medio</div><b>${pct(avgAdh)}</b><small>de las sesiones</small></div>
        <div class="rp-k"><div class="label">Con alertas</div><b>${rows.filter((r) => r.alerts.length).length}</b><small>a revisar</small></div>
        <div class="rp-k"><div class="label">Renovar pronto</div><b>${rows.filter((r) => r.daysLeft != null && r.daysLeft <= 10).length}</b><small>en 10 días o menos</small></div>
      </div>
      <div class="rp-wrap"><table class="rp-table"><thead><tr><th>Atleta</th><th>Lleva</th><th>Cumplimiento</th><th>Semana</th><th>Cargas</th><th>Alertas</th></tr></thead><tbody>
        ${[...rows].sort((x, y) => (x.adh ?? 101) - (y.adh ?? 101)).map((r) => `<tr><td><b>${esc(r.a.name)}</b><br><span class="muted">${esc(progName(r.a.program_id))}</span></td><td>${antig(r.days)}</td><td>${pct(r.adh)}</td><td>${r.week ? wkLabel(r.week) : "—"}</td><td>${r.lm.length}</td><td>${r.alerts.length ? `<span class="rp-down">${r.alerts.length}</span>` : `<span class="rp-up">0</span>`}</td></tr>`).join("")}
      </tbody></table></div>
      ${rows.some((r) => !r.hasDates) ? `<p class="muted" style="font-size:12px;margin:8px 0 0">El cumplimiento se calcula con las sesiones marcadas como hechas hasta la semana del plan en la que va cada atleta.</p>` : ""}
    </div>
    ${rows.map(card).join("")}`}
  </div>`;
}

// ---- Gráficos del resumen (SVG propio, sin librerías) ----
const CH = { pink: "#E0156F", blue: "#2E6BD9", green: "#0F7A5A" };
const chartBox = (title, svg, legend = "") => `<div style="margin-top:12px"><div class="label">${title}</div>${legend}<div style="margin-top:6px">${svg}</div></div>`;
const fmtN = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString("es-ES");
// Sesiones hechas en cada semana del plan, sobre las que tocaban
function chartWeeks(r) {
  if (!r.wk?.length) return "";
  const W = 360, H = 150, L = 26, B = 22, T = 14, max = Math.max(1, ...r.wk.map((x) => x.plan));
  const bw = (W - L - 8) / 8, y = (v) => H - B - ((H - B - T) * v) / max;
  const bars = r.wk.map((x, i) => {
    const xx = L + i * bw + 5, w = bw - 10, cur = x.w === r.week;
    return `<g><title>Semana ${wkLabel(x.w)}: ${x.done} de ${x.plan} sesiones</title>
      <rect x="${xx}" y="${y(x.plan)}" width="${w}" height="${Math.max(0, H - B - y(x.plan))}" rx="4" fill="var(--line)"></rect>
      ${x.done ? `<rect x="${xx}" y="${y(x.done)}" width="${w}" height="${Math.max(0, H - B - y(x.done))}" rx="4" fill="${CH.pink}"></rect>` : ""}
      <text x="${xx + w / 2}" y="${H - 7}" text-anchor="middle" font-size="10" fill="currentColor" ${cur ? 'font-weight="800"' : 'opacity=".7"'}>${wkLabel(x.w)}</text>
      ${x.plan ? `<text x="${xx + w / 2}" y="${y(x.plan) - 3}" text-anchor="middle" font-size="9" fill="currentColor" opacity=".75">${x.done}/${x.plan}</text>` : ""}</g>`;
  }).join("");
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Sesiones hechas por semana del plan" style="display:block;max-width:560px;color:var(--fg)">
    <line x1="${L}" x2="${W - 4}" y1="${H - B}" y2="${H - B}" stroke="var(--line)"></line>${bars}</svg>`;
  return chartBox("Sesiones hechas por semana del plan", svg, `<div class="muted" style="font-size:12px;margin-top:2px"><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${CH.pink};vertical-align:-1px"></span> hechas &nbsp; <span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--line);vertical-align:-1px"></span> las que tocaban</div>`);
}
// Evolución del peso en los ejercicios más registrados (últimos 90 días)
function chartLoads(r) {
  const since = addDays(todayISO(), -90), rows = (r.la || []).filter((x) => x.day >= since);
  const by = {}; rows.forEach((x) => { const k = String(x.exercise || "").trim().toLowerCase(); if (k) (by[k] = by[k] || { name: x.exercise, pts: [] }).pts.push({ d: x.day, v: +x.kg }); });
  const ex = Object.values(by).filter((e) => e.pts.length >= 2).sort((a, b) => b.pts.length - a.pts.length).slice(0, 3);
  if (!ex.length) return "";
  const cols = [CH.pink, CH.blue, CH.green], W = 360, H = 170, L = 34, Rm = 12, T = 12, B = 22;
  const all = ex.flatMap((e) => e.pts), t = (d) => new Date(d + "T12:00:00").getTime();
  const t0 = Math.min(...all.map((p) => t(p.d))), t1 = Math.max(...all.map((p) => t(p.d))) || t0 + 1;
  let lo = Math.min(...all.map((p) => p.v)), hi = Math.max(...all.map((p) => p.v)); const pad = Math.max(2, (hi - lo) * 0.15); lo = Math.max(0, lo - pad); hi += pad;
  const X = (d) => L + ((W - L - Rm) * (t(d) - t0)) / Math.max(1, t1 - t0), Y = (v) => H - B - ((H - B - T) * (v - lo)) / (hi - lo);
  const ticks = [lo, (lo + hi) / 2, hi].map((v) => `<line x1="${L}" x2="${W - Rm}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)" stroke-dasharray="2 3"></line><text x="${L - 4}" y="${Y(v) + 3}" text-anchor="end" font-size="9" fill="currentColor" opacity=".7">${Math.round(v)}</text>`).join("");
  const lines = ex.map((e, i) => {
    const pts = e.pts.sort((a, b) => (a.d < b.d ? -1 : 1));
    return `<polyline points="${pts.map((p) => `${X(p.d).toFixed(1)},${Y(p.v).toFixed(1)}`).join(" ")}" fill="none" stroke="${cols[i]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"></polyline>` +
      pts.map((p) => `<circle cx="${X(p.d).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="4" fill="${cols[i]}" stroke="var(--surface,#fff)" stroke-width="2"><title>${esc(e.name)} · ${fmtDate(p.d)}: ${fmtN(p.v)} kg</title></circle>`).join("");
  }).join("");
  const d0 = new Date(t0), d1 = new Date(t1), f = (d) => `${d.getDate()}/${d.getMonth() + 1}`;
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Evolución del peso en los ejercicios" style="display:block;max-width:560px;color:var(--fg)">${ticks}${lines}
    <text x="${L}" y="${H - 6}" font-size="9" fill="currentColor" opacity=".7">${f(d0)}</text><text x="${W - Rm}" y="${H - 6}" text-anchor="end" font-size="9" fill="currentColor" opacity=".7">${f(d1)}</text>
    <text x="4" y="${T}" font-size="9" fill="currentColor" opacity=".7">kg</text></svg>`;
  const legend = `<div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;margin-top:2px">${ex.map((e, i) => { const p = e.pts, d = p[p.length - 1].v - p[0].v; return `<span><span style="display:inline-block;width:14px;height:3px;border-radius:2px;background:${cols[i]};vertical-align:3px"></span> ${esc(e.name)} <b>${fmtN(p[p.length - 1].v)} kg</b>${d ? ` (${d > 0 ? "+" : ""}${fmtN(d)})` : ""}</span>`; }).join("")}</div>`;
  return chartBox("Evolución de cargas (últimos 3 meses)", svg, legend);
}
// Tests: una mini gráfica por prueba
function chartTests(r) {
  const ta = (r.ta || []).slice(-8); if (ta.length < 2) return "";
  const mets = [["jump", "Salto", "cm", true], ["sprint", "Sprint", "s", false], ["agility", "Agilidad", "s", false], ["weight", "Peso", "kg", null]];
  const mini = mets.map(([k, lbl, u, up]) => {
    const pts = ta.filter((x) => x[k] != null).map((x) => ({ d: x.day, v: +x[k] })); if (pts.length < 2) return "";
    const W = 160, H = 70, P = 8, lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v)), rg = hi - lo || 1;
    const X = (i) => P + ((W - 2 * P) * i) / (pts.length - 1), Y = (v) => H - P - ((H - 2 * P - 10) * (v - lo)) / rg;
    const d = pts[pts.length - 1].v - pts[0].v, better = up == null ? null : (d > 0) === up;
    const col = d === 0 || better == null ? "var(--fg)" : better ? CH.green : "var(--danger)";
    return `<div class="rp-k" style="padding:8px"><div class="label">${lbl}</div><b style="font-size:17px">${fmtN(pts[pts.length - 1].v, 2)} ${u}</b> <small style="color:${col};font-weight:700">${d ? `${d > 0 ? "+" : ""}${fmtN(d, 2)}` : "="}</small>
      <svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${lbl}: de ${fmtN(pts[0].v, 2)} a ${fmtN(pts[pts.length - 1].v, 2)} ${u}" style="display:block;margin-top:4px;color:var(--fg)">
      <polyline points="${pts.map((p, i) => `${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(" ")}" fill="none" stroke="${CH.pink}" stroke-width="2" stroke-linejoin="round"></polyline>
      ${pts.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(p.v).toFixed(1)}" r="3.5" fill="${CH.pink}" stroke="var(--surface,#fff)" stroke-width="1.5"><title>${fmtDate(p.d)}: ${fmtN(p.v, 2)} ${u}</title></circle>`).join("")}</svg></div>`;
  }).join("");
  return mini ? `<div class="rp-kpis" style="margin-top:6px">${mini}</div>` : "";
}

// =====================================================================
//  CARGA MÁXIMA EN LA SESIÓN: al terminar, el atleta apunta el peso de cada ejercicio
// =====================================================================
const NO_LOAD = /carrera|trote|descanso|skierg|ergómetro|ergometro|bici|burpee|salto|sprint|plancha|hollow|dead ?bug|pallof|copenhague|flexiones|dominadas|nórdico|nordico|movilidad|estiramiento|comba|escalera|agilidad|lanzamiento|reacción|reaccion|desplazamiento|isométric|isometric|respiración|respiracion|caminar|andar|foam|rodillo|activación|activacion/i;
// "4×6 · RPE 8" → "4x6" (el formato corto que acepta la base de datos)
function setsOf(dose) { const m = String(dose || "").match(/(\d{1,2})\s*[×xX]\s*(\d{1,3})/); return m ? `${m[1]}x${m[2]}` : null; }
function loadable(name, dose) { return !NO_LOAD.test(name || "") && /\d+\s*[×x]\s*\d+/.test(dose || ""); }
const loadCache = {}, loadLoading = new Set();
function lastKg(who, name) {
  const L = loadCache[who.id]; if (!L) return null;
  const n = String(name).trim().toLowerCase(); let best = null, last = null;
  L.forEach((x) => { if (String(x.exercise || "").trim().toLowerCase() !== n || x.kg == null) return; if (!last || x.day > last.day) last = x; if (best == null || +x.kg > best) best = +x.kg; });
  return last ? { last: +last.kg, day: last.day, best } : null;
}
function ensureLoads(who) {
  if (loadCache[who.id] || loadLoading.has(who.id)) return;
  loadLoading.add(who.id);
  q(sb.from("loads").select("exercise,kg,day").eq("user_id", who.id).order("day", { ascending: false }).limit(1000))
    .then((r) => { loadCache[who.id] = r || []; if (tab === "plan") renderPlan(); })
    .catch(() => { loadCache[who.id] = []; })
    .finally(() => loadLoading.delete(who.id));
}
function loadBoxHTML(list, who, k, other) {
  if (!list.length) return "";
  ensureLoads(who);
  const seen = new Set(), rows = list.filter(([n]) => { const key = n.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
  return `<details class="ldbox" style="margin:12px 16px 0;border:1px solid var(--line);border-radius:14px;padding:10px 12px;background:var(--surface)">
    <summary style="cursor:pointer;font-weight:700;font-size:15px">📝 ${other ? "Apuntar sus cargas de hoy" : "Apunta tu carga máxima de hoy"}</summary>
    <p class="muted" style="font-size:13px;margin:6px 0 8px">${other ? "El peso más alto que ha movido en cada ejercicio." : "Al terminar, pon el peso más alto que has movido en cada ejercicio. Deja en blanco los que no hayas hecho."}</p>
    ${rows.map(([n, dose], i) => { const lk = lastKg(who, n); return `<div class="row" style="justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid var(--line)">
      <label for="ld-${esc(k)}-${i}" style="min-width:0;flex:1;font-size:14px"><b>${esc(n)}</b><br><span class="muted" style="font-size:12px">${lk ? `Última: ${lk.last.toLocaleString("es-ES")} kg · Mejor: ${lk.best.toLocaleString("es-ES")} kg` : "Sin registros todavía"}</span></label>
      <span class="row" style="gap:6px;flex-shrink:0"><input id="ld-${esc(k)}-${i}" class="ld-in" type="number" inputmode="decimal" min="0" max="400" step="0.5" placeholder="${lk ? esc(String(lk.last)) : "kg"}" data-ex="${esc(n)}" data-dose="${esc(dose)}" style="width:84px;padding:10px;font-size:16px;text-align:center"><span class="muted" style="font-size:13px">kg</span></span></div>`; }).join("")}
    <button class="btn" style="width:100%;margin-top:10px" data-ldsave="${esc(k)}">Guardar cargas</button>
  </details>`;
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-ldsave]"); if (!t) return;
  const box = t.closest(".ldbox"), who = viewAs && tab === "plan" && me.is_admin ? viewAs : me;
  const vals = [...box.querySelectorAll(".ld-in")].map((x) => ({ ex: x.dataset.ex, dose: x.dataset.dose, kg: parseFloat(String(x.value).replace(",", ".")) })).filter((v) => isFinite(v.kg) && v.kg > 0 && v.kg <= 400);
  if (!vals.length) { toast("Escribe al menos un peso"); return; }
  t.disabled = true;
  try {
    const day = todayISO();
    for (const v of vals) await rpc("add_load", { p_user: who.id, p_exercise: v.ex, p_kg: v.kg, p_sets: setsOf(v.dose), p_rpe: null, p_day: day });
    loadCache[who.id] = [...vals.map((v) => ({ exercise: v.ex, kg: v.kg, day })), ...(loadCache[who.id] || [])];
    if (who.id === me.id) myLoads = []; // se recargan al abrir Mi progreso
    const ups = vals.filter((v) => { const prev = (loadCache[who.id] || []).filter((x) => x.day < day && String(x.exercise).toLowerCase() === v.ex.toLowerCase()); return prev.length && v.kg > Math.max(...prev.map((x) => +x.kg)); }).length;
    toast(ups ? `Cargas guardadas · ¡${ups} récord${ups > 1 ? "s" : ""}! 💪` : "Cargas guardadas");
    renderPlan();
  } catch (err) { toast(err.message || "No se han podido guardar"); t.disabled = false; }
});

// =====================================================================
//  VÍDEO PROPIO (solo el entrenador): pegar el enlace de un vídeo para un ejercicio
// =====================================================================
(() => { const st = document.createElement("style"); st.textContent = `
.comp-tg{border-color:var(--danger)}.pick-i.comp-tg:has(input:checked){background:var(--danger);border-color:var(--danger);color:#fff}
.ex-ck{grid-column:1/-1;justify-self:start;margin-top:10px;border:2px solid var(--line);background:transparent;color:var(--fg);border-radius:999px;padding:8px 16px;font:800 14px var(--body);cursor:pointer;min-height:40px}
.ex.ck-on{background:color-mix(in srgb,var(--pelota) 18%,transparent)}.ex.ck-on .n::before{content:"✓ ";color:var(--ball-deep)}
.ex-ck.ro{cursor:default;display:inline-block}.ex-ck.ro.off{color:var(--muted);border-style:dashed}
.ex.ck-on .ex-ck:not(.alt){background:var(--ball-deep);border-color:var(--ball-deep);color:#fff}
.ck-count{margin-top:6px;font:700 13px var(--body);color:var(--muted)}.ck-count.all{color:var(--ball-deep)}.ck-count.warn{color:var(--danger)}
.ex-prev{grid-column:1/-1;font:600 12px var(--body);color:var(--muted);margin-top:4px;opacity:.85}.ex-prev.rep{color:var(--danger);opacity:1}
.ck-opts{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}.ck-opts .ex-ck{margin-top:0;padding:8px 12px;font-size:13px}.ex-ck.alt{font-weight:700;border-style:dashed}.ck-q{font:800 14px var(--body)}
.ex.ck-a{background:color-mix(in srgb,#f5a623 16%,transparent)}.ex.ck-a .n::before{content:"≈ ";color:#b8730a}.ex.ck-a .ex-ck:not(.alt){background:#b8730a;border-color:#b8730a;color:#fff}
.ex.ck-x{background:color-mix(in srgb,var(--danger) 10%,transparent)}.ex.ck-x .n::before{content:"✗ ";color:var(--danger)}.ex.ck-x .ex-ck:not(.alt){background:var(--danger);border-color:var(--danger);color:#fff}
.pulse{animation:ckp 1s ease-in-out 3}@keyframes ckp{50%{transform:scale(1.05)}}
.ex-tools{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.ex-tools .vid-edit{margin-left:0}
.ex-note{grid-column:1/-1;margin-top:8px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--pelota) 35%,var(--surface));border-left:4px solid var(--pelota);font-size:14px;color:var(--fg)}
.ex.gone>*:not(.ex-tools):not(.gone-tag){opacity:.4}.ex.gone .n{text-decoration:line-through}
.gone-tag{grid-column:1/-1;font:800 11px var(--body);letter-spacing:.08em;text-transform:uppercase;color:var(--danger)}
.vid-edit{margin-left:8px;border:1px dashed var(--line);background:transparent;color:var(--fg);border-radius:999px;padding:6px 10px;font:700 12px var(--body);cursor:pointer;vertical-align:middle}
.ve-back{position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.45)}
.ve-sheet{position:fixed;left:0;right:0;bottom:0;z-index:81;background:var(--surface,#fff);color:var(--fg);border-radius:20px 20px 0 0;padding:16px max(16px,env(safe-area-inset-left)) calc(18px + env(safe-area-inset-bottom));box-shadow:0 -8px 30px rgba(0,0,0,.25)}
.ve-sheet input{width:100%;box-sizing:border-box;font-size:16px;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg)}`;
  document.head.appendChild(st); })();
const veRoot = document.createElement("div"); document.body.appendChild(veRoot);
function veClose() { veRoot.innerHTML = ""; }
let veOld = "";
function veApply(qq) { document.querySelectorAll("a.vid").forEach((a) => { if (a.dataset.q === qq) { a.href = VIDS[qq] || a.href; a.textContent = "▶ Ver vídeo" + (VIDS[qq] ? " ★" : ""); } }); if (!VIDS[qq] && tab === "plan") renderPlan(); }
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-vedit],[data-vesave],[data-vedel],[data-veclose]"); if (!b || !me?.is_admin) return;
  if (b.dataset.vedit != null) {
    const qq = b.dataset.vedit, old = b.dataset.vold || "", nm = b.dataset.vname || qq, curV = VIDS[qq] || VIDS[old] || "";
    veOld = old;
    veRoot.innerHTML = `<div class="ve-back" data-veclose="1"></div><div class="ve-sheet" role="dialog" aria-modal="true" aria-label="Mi vídeo para este ejercicio">
      <h3 style="margin:0">Tu vídeo para este ejercicio</h3>
      <p class="muted" style="font-size:13px;margin:6px 0 10px">Ejercicio: <b>${esc(nm)}</b>. Pega el enlace (YouTube, Instagram, TikTok, Vimeo o Google Drive). Se queda guardado para <b>todos tus atletas</b>, en cualquier programa y semana donde salga este ejercicio.</p>
      <label class="label" for="ve-url">Enlace del vídeo</label>
      <input id="ve-url" type="url" inputmode="url" autocomplete="off" placeholder="https://…" value="${esc(curV)}">
      <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn" data-vesave="${esc(qq)}">Guardar</button>${curV ? `<button class="btn ghost" data-vedel="${esc(qq)}">Quitar mi vídeo</button>` : ""}<button class="btn ghost" data-veclose="1">Cancelar</button></div>
      <p class="muted" style="font-size:12px;margin:10px 0 0">Si lo quitas, vuelve a salir el vídeo automático.</p></div>`;
    setTimeout(() => $("#ve-url")?.focus(), 50); return;
  }
  if (b.dataset.veclose) return veClose();
  const qq = b.dataset.vesave ?? b.dataset.vedel; b.disabled = true;
  try {
    if (b.dataset.vesave != null) {
      const url = String($("#ve-url").value || "").trim();
      if (!VID_OK.test(url) || url.length > 500) { toast("Pega un enlace de YouTube, Instagram, TikTok, Vimeo o Google Drive que empiece por https://"); b.disabled = false; return; }
      await q(sb.from("video_links").upsert({ q: qq, url, updated_at: new Date().toISOString() }));
      VIDS[qq] = url; toast("Vídeo guardado");
    } else {
      await q(sb.from("video_links").delete().eq("q", qq));
      if (veOld && veOld !== qq && VIDS[veOld]) { await q(sb.from("video_links").delete().eq("q", veOld)).catch(() => {}); delete VIDS[veOld]; }
      delete VIDS[qq]; toast("Vuelve el vídeo automático");
    }
    veApply(qq); veClose();
  } catch (err) { toast(err.message || "No se ha podido guardar"); b.disabled = false; }
});

// =====================================================================
//  CARRERA: cuándo se corren los 5 / 10 km
//  Semana 4A: prueba de control · Semana 4B (la 8): la distancia completa. Van en el día de la tirada larga.
// =====================================================================
function runTestKm(km, week, level) {
  if (week === 8) return km;
  return km === 10 ? (level === 0 ? 5 : 6) : (level === 0 ? 3 : 5);
}
function runTestDay(d, week, level, km) {
  if (week !== 4 && week !== 8) return d;
  const dist = runTestKm(km, week, level), fin = week === 8;
  const ex = [
    ["Calentamiento: trote suave", "Muy cómodo, para entrar en calor.", "", "calentamiento carrera trote suave"],
    ["Técnica y 2 progresivos", "Skipping, talones al glúteo y 2 progresivos de 80 m.", "", "técnica de carrera ejercicios"],
    [fin ? `¡Tus ${km} km!` : `Prueba de control: ${dist} km`, fin ? `Corre los ${km} km seguidos. Empieza tranquilo, mantén el ritmo y aprieta en el último kilómetro. Apunta tu tiempo.` : `Corre ${dist} km seguidos a un ritmo cómodo pero exigente. Apunta tu tiempo: así vemos cómo vas y ajustamos los ritmos.`, "", "cómo correr 5 km ritmo"],
    ["Vuelta a la calma: trote y estiramientos", "Trote muy suave y estira gemelos y cuádriceps.", "", "estiramientos después de correr"],
  ];
  return { ...d, title: fin ? `Día de los ${km} km` : `Prueba de ${dist} km`, plio: true, swapKey: "runtest" + week,
    ex: { A: ex, B: ex, C: ex }, doseOv: `10 min|2 × 20 m|${dist} km|8 min`, restOv: "Sin pausas: corre seguido",
    note: fin ? `Hoy es el día: corre tus ${km} km. Duerme bien la noche antes, come ligero 2–3 h antes y bebe agua. Cuando termines, apunta tu tiempo y díselo a tu entrenador.` : "Prueba de mitad del plan: no hace falta ir al máximo. Apunta el tiempo; en la semana 4B correrás la distancia completa." };
}
function runGoalHTML(who, week, lv) {
  const km = planProg === 6 ? 5 : planProg === 7 ? 10 : (addonOf(who) ? (addonOf(who).prog === 7 ? 10 : 5) : 0);
  if (!km) return "";
  const ctl = runTestKm(km, 4, lv);
  const now = week === 8 ? `<b>¡Esta semana corres tus ${km} km!</b> ` : week === 4 ? `<b>Esta semana tienes la prueba de ${ctl} km.</b> ` : "";
  return `<div class="banner" style="margin-top:18px;border-left:4px solid var(--ball)">🏁 ${now}<b>Cuándo corres los ${km} km:</b> prueba de control de ${ctl} km en la <b>semana 4A</b> y los <b>${km} km completos en la semana 4B</b> (la última del plan). Las dos van el día de la tirada larga. Hasta entonces, las series, la tirada larga y la fuerza te preparan para llegar.</div>`;
}

// =====================================================================
//  SEMANA DE COMPETICIÓN (la marca el atleta o el entrenador en "Tu semana")
//  Días de competición + días que puede entrenar físico → sesiones cortas para llegar fresco.
//  Usa las sesiones de competición del programa (Editar plan) y, si no tiene, unas genéricas.
// =====================================================================
const GEN_COMP = {
  sessions: [
    { label: "Sesión 1 · 3–4 días antes · 35–40 min", title: "Fuerza de mantenimiento", blocks: [
      { sec: "Calentamiento", rows: [["Movilidad de cadera y hombros", "5 min", "movilidad cadera hombros calentamiento", "Suave, sin prisa."], ["Saltitos suaves en el sitio", "2 × 20 s", "saltos suaves calentamiento", ""]] },
      { sec: "Parte principal", rows: [["Sentadilla goblet", "3 × 5", "sentadilla goblet", "Peso que podrías mover 8 veces. Sin llegar al fallo."], ["Peso muerto rumano con mancuernas", "3 × 6", "peso muerto rumano mancuernas", "Espalda neutra, controla la bajada."],
        ["Remo con mancuerna a una mano", "3 × 8", "remo mancuerna una mano", ""], ["Flexiones", "3 × 8", "flexiones técnica", "Cuerpo en línea."], ["Salto al cajón", "3 × 3", "salto al cajón", "Máxima intención y aterriza suave. Descansa bien entre series."]] }],
      note: "Volumen bajo: mantienes la fuerza sin cansarte. Termina con la sensación de que podrías hacer más." },
    { label: "Sesión 2 · 1–2 días antes · 20–25 min", title: "Activación pre-competición", blocks: [
      { sec: "Calentamiento", rows: [["Trote suave o bici", "5 min", "trote suave calentamiento", ""], ["Skipping y talones al glúteo", "2 × 15 m", "skipping técnica carrera", ""]] },
      { sec: "Chispa", rows: [["Sprint corto", "4 × 10 m", "sprint 10 metros", "Rápido y relajado. Vuelve andando."], ["Desplazamiento lateral rápido", "3 × 6 m por lado", "desplazamiento lateral pádel", ""],
        ["Salto vertical", "2 × 3", "salto vertical técnica", "Pocas repeticiones, muy explosivas."], ["Split-step y salida en 2 pasos", "3 × 4", "split step pádel", "Reacciona rápido."]] }],
      note: "Corta y rápida: despierta el cuerpo sin cansarlo. Nada de llegar con las piernas cargadas." }],
  matchday: { label: "Antes de competir · 15–20 min", title: "Activación antes de competir", blocks: [
    { sec: "Movilidad", rows: [["Movilidad dinámica de piernas y hombros", "5 min", "movilidad dinámica calentamiento", ""]] },
    { sec: "Activación", rows: [["Desplazamientos laterales y frontales", "2 × 20 s", "desplazamientos pádel calentamiento", ""], ["Sprints cortos progresivos", "3 × 5 m", "sprint corto aceleración", ""], ["Saltitos de tobillo", "2 × 10", "saltos de tobillo pogo", ""]] }],
    note: "Hazla justo antes de competir. Entre partidos, mantente en movimiento y bebe agua." },
  sessionsB: [
    { label: "35–40 min", title: "Fuerza de mantenimiento (B)", blocks: [
      { sec: "Calentamiento", rows: [["Movilidad de tobillo y cadera", "5 min", "movilidad tobillo cadera", "Suave."], ["Jumping jacks", "2 × 20 s", "jumping jacks", ""]] },
      { sec: "Parte principal", rows: [["Zancada atrás con mancuernas", "3 × 5 por pierna", "zancada atrás mancuernas", "Controla la bajada, sin llegar al fallo."], ["Hip thrust", "3 × 6", "hip thrust", "Aprieta el glúteo arriba 1 s."],
        ["Press de hombro con mancuerna a un brazo", "3 × 6", "press hombro mancuerna un brazo", ""], ["Remo en polea baja", "3 × 8", "remo polea baja", ""], ["Salto horizontal", "3 × 3", "salto horizontal técnica", "Máxima intención, aterriza suave."]] }],
      note: "Otra sesión corta para mantener la fuerza. Termina con la sensación de que podrías hacer más." },
    { label: "20–25 min", title: "Activación pre-competición (B)", blocks: [
      { sec: "Calentamiento", rows: [["Bici o comba suave", "5 min", "comba suave calentamiento", ""], ["Movilidad dinámica de cadera", "2 × 8 por lado", "movilidad dinámica cadera", ""]] },
      { sec: "Chispa", rows: [["Salida de 5 m a una señal", "5 × 5 m", "salida reacción sprint", "Reacciona y sal rápido."], ["Desplazamiento en diagonal (atrás y adelante)", "3 × 4", "desplazamientos diagonal pádel", ""],
        ["Salto lateral sobre una línea", "2 × 6", "salto lateral línea", "Rápido y ligero."], ["Pogo (saltitos de tobillo)", "2 × 10", "saltos de tobillo pogo", ""]] }],
      note: "Corta y rápida, distinta a la otra activación. Sales con las piernas despiertas, no cansadas." }],
  matchday2: { label: "Antes de competir · 2.º día · 20 min", title: "Activación del 2.º día", blocks: [
    { sec: "Soltar", rows: [["Bici o trote muy suave", "5 min", "trote suave calentamiento", "Para quitar la rigidez del día anterior."], ["Movilidad de cadera, tobillo y hombro", "5 min", "movilidad cadera tobillo hombro", ""]] },
    { sec: "Activación", rows: [["Desplazamientos laterales suaves", "2 × 20 s", "desplazamientos pádel calentamiento", ""], ["Sprints cortos progresivos", "2 × 5 m", "sprint corto aceleración", ""], ["Split-step y salida", "2 × 4", "split step pádel", ""]] }],
    note: "Más movilidad y menos intensidad que ayer: llegas suelto sin gastar energía." },
  rec: { title: "Recuperación activa", label: "Después de competir · 20–30 min", blocks: [
    { sec: "Soltar piernas", rows: [["Bici suave o caminar", "15 min", "bici estática suave", "Muy cómodo, sin cansarte."], ["Foam roller de piernas y espalda", "5 min", "foam roller piernas", ""], ["Movilidad de cadera, tobillo y hombro", "5 min", "movilidad cadera tobillo hombro", ""]] }],
    note: "Solo para soltar y recuperar. Si estás muy cargado, cámbiala por un paseo." },
  light: { title: "Movilidad y trabajo suave", label: "Lejos de la competición · 25–30 min", blocks: [
    { sec: "Suave", rows: [["Bici o trote muy suave", "10–15 min", "trote suave", ""], ["Movilidad de cadera, tobillo y hombro", "5 min", "movilidad cadera tobillo hombro", ""], ["Core: plancha frontal", "3 × 30 s", "plancha frontal técnica", ""], ["Puente de glúteo", "3 × 10", "puente de glúteo", ""]] }],
    note: "Te mueves sin cargar: la semana va de llegar fresco." },
};
// Opciones de «Cambiar» para los ejercicios de la semana de competición que no tienen familia
const COMP_NAMES = new Set();
const COMP_ACT = VX(`
    Sprint corto|Rápido y relajado, vuelve andando.
    Salida de 5 m a una señal|Reacciona y sal rápido.
    Desplazamiento lateral rápido|Pasos cortos, bajo y rápido.
    Desplazamiento en diagonal (atrás y adelante)|Como en la pista.
    Split-step y salida en 2 pasos|Reacciona rápido.
    Salto vertical|Pocas repeticiones, muy explosivas.
    Salto lateral sobre una línea|Rápido y ligero.
    Pogo (saltitos de tobillo)|Tobillos firmes, contacto corto.
    Skipping y talones al glúteo|Técnica de carrera.
    Comba suave|Ritmo cómodo.
    Bici o trote muy suave|Muy cómodo.
    Movilidad de cadera, tobillo y hombro|Suave, sin prisa.
    Movilidad dinámica de piernas y hombros|Balanceos y círculos.
    Foam roller de piernas y espalda|Despacio en las zonas cargadas.`);
const COMP_STR = VX(`
    Sentadilla goblet|Sin llegar al fallo.
    Zancada atrás con mancuernas|Controla la bajada.
    Peso muerto rumano con mancuernas|Espalda neutra.
    Hip thrust|Aprieta arriba 1 s.
    Remo con mancuerna a una mano|Sin girar el tronco.
    Remo en polea baja|Pecho alto.
    Flexiones|Cuerpo en línea.
    Press de hombro con mancuerna a un brazo|Abdomen firme.
    Press Pallof|No dejes que te gire.
    Plancha frontal|Cuerpo en línea.
    Salto al cajón|Aterriza suave.
    Salto horizontal|Aterriza suave.
    Rotación explosiva con landmine|Cadera primero.`);
// Fila sin golpear el suelo ni la pared (cambia slams y lanzamientos también aquí)
const niRow = (rf, prog) => (w) => { const ni = noImpact([w[0], w[3] || "", w[1], w[2]], prog); return rf(ni ? [ni[0], w[1], ni[3], ni[1]] : w); };
function compPlan(wp, P0) {
  const comp = [...new Set((wp.comp || []).map(Number))].filter((d) => d >= 0 && d < 7).sort((a, b) => a - b);
  if (!comp.length) return null;
  const first = comp[0];
  const fis = Object.keys(wp.fis || {}).map(Number).filter((d) => !comp.includes(d)).sort((a, b) => a - b);
  const S = P0?.competition?.sessions?.length ? P0.competition.sessions : GEN_COMP.sessions;
  const rng = (s, i) => {
    const m = String(s.label || "").match(/(\d+)\s*(?:[–-]\s*(\d+))?\s*d[ií]as?\s+antes/i); if (m) return [+m[1], +(m[2] || m[1])];
    if (/(d[ií]a antes|v[ií]spera)/i.test(s.label || "")) return [1, 1];
    return [S.length - i, S.length - i];
  };
  const before = fis.filter((d) => d < first), pairs = [];
  S.forEach((s, i) => { const [lo, hi] = rng(s, i); before.forEach((d) => { const dist = first - d; pairs.push([dist < lo ? lo - dist : dist > hi ? dist - hi : 0, i, d]); }); });
  pairs.sort((a, b) => a[0] - b[0] || b[2] - a[2]);
  const uS = new Set(), uD = new Set();
  for (const [pen, i, d] of pairs) { if (pen > 2 || uS.has(i) || uD.has(d)) continue; uS.add(i); uD.add(d); }
  const dd = [...uD].sort((a, b) => a - b), ss = [...uS].sort((a, b) => a - b), out = {};
  dd.forEach((d, j) => (out[d] = { t: "s", s: S[ss[j]] }));
  fis.forEach((d) => {   // días sin sesión asignada: lejos = fuerza de mantenimiento, medio = suave, cerca = activación, después = recuperación
    if (out[d]) return; const dist = first - d;
    out[d] = d > first ? { t: "rec", s: GEN_COMP.rec } : dist >= 5 ? { t: "s", s: S[0] } : dist >= 3 ? { t: "light", s: GEN_COMP.light } : { t: "act", s: S[S.length - 1] };
  });
  // Sin repetir la misma sesión dos días: la segunda vez va la variante B
  const used = new Set();
  Object.keys(out).map(Number).sort((a, b) => a - b).forEach((d) => {
    const o = out[d], k = o.s?.title || "";
    if (used.has(k)) {
      if (o.t === "rec") o.s = used.has(GEN_COMP.light.title) ? o.s : (o.t = "light", GEN_COMP.light);
      else { const far = first - d >= 3; o.s = GEN_COMP.sessionsB[far ? 0 : 1]; if (used.has(o.s.title)) o.s = GEN_COMP.sessionsB[far ? 1 : 0]; }
    }
    used.add(o.s?.title || "");
  });
  const M = P0?.matchday?.blocks?.length ? P0.matchday : GEN_COMP.matchday;
  comp.forEach((d, i) => (out[d] = { t: "match", s: i === 0 || comp[i - 1] !== d - 1 ? M : GEN_COMP.matchday2 }));
  // Lo que eligió el entrenador para cada día de físico (sesión del programa o recuperación)
  Object.entries(wp.cpick || {}).forEach(([d, k]) => { d = +d; if (!out[d] || out[d].t === "match") return;
    if (k === "_rec") out[d] = { t: "rec", s: GEN_COMP.rec }; else if (k === "_act") out[d] = { t: "act", s: S[S.length - 1] }; else if (P0?.days?.some((x) => x.key === k.split("~")[0])) out[d] = { t: "prog", key: k }; });
  return { comp, first, days: out };
}
// Fila con «Cambiar», «Nota» y «Quitar» del entrenador para bloques sueltos (calentamiento, semana de competición…)
function coachExRow(rowF, who, other) {
  return (w) => { if (HIDE_EX(w[0])) return ""; const ni = noImpact([w[0], w[3] || "", w[1], w[2]], planProg), ww = ni ? [ni[0], w[1], ni[3], ni[1]] : w;
    COMP_NAMES.add(plain(ww[0]));
    const ms = mySwapOf(who, ww[0]), shown = ms?.n ? [ms.n, ms.d || ww[1], ms.v || ms.n, ms.c || ""] : ms?.d ? [ww[0], ms.d, ww[2], ww[3]] : ww;
    let h = rowF([shown[0], shown[1], shown[2], cueFor(shown[0], shown[3])]);
    if (ms?.n && me.is_admin && other) h = h.replace(/<\/div>$/, `<span class="cue" style="color:var(--ball-deep);font-weight:700">↻ Cambiado por ti · antes: ${esc(ww[0])}</span></div>`);
    if (me.is_admin && other) h = h.replace(/<\/div>$/, coachTools(ww[0], !!(ms?.n || ms?.d)) + "</div>");
    return exFin(ww[0], h); };
}
function compWeekHTML(who, other, wp, week, rowF, progCard) {
  const cp = compPlan(wp, P); if (!cp) return "";
  // Filas con nota y «Quitar» del entrenador (sin «Cambiar»: son sesiones de la semana de competición)
  const row = coachExRow(rowF, who, other);
  const names = cp.comp.map((d) => DOW[d]);
  const list = names.length > 1 ? names.slice(0, -1).join(", ") + " y " + names[names.length - 1] : names[0];
  const ck = (d, t) => ` data-ck="${esc(`${who.id}|${planProg}|${week}|comp-${d}-${t}`)}"${other ? ` data-ckro="${esc(who.name.split(" ")[0])}"` : ""}`;
  const hora = (d, t) => { const h = t === "match" ? wp.pad?.[d]?.h : wp.fis?.[d]; return h ? ` · ${esc(h)} h` : ""; };
  const tag = { s: ["Semana de", "competición"], act: ["Semana de", "competición"], light: ["Semana de", "competición"], rec: ["Después de", "competir"], match: ["Día de", "competición"] };
  const cards = Object.keys(cp.days).map(Number).sort((a, b) => a - b).map((d) => {
    if (cp.days[d].t === "prog") return progCard ? progCard(cp.days[d].key, d) : "";
    const { t, s: x } = cp.days[d], dist = cp.first - d;
    let lbl = String(x.label || "").replace(/^Sesión \d+\s*·\s*/i, "");
    if (t !== "match") {   // días que faltan de verdad, no el rango del programa
      lbl = lbl.replace(/^(\d+\s*(?:[–-]\s*\d+)?\s*d[ií]as?\s+antes|d[ií]a antes|v[ií]spera|lejos de la competición|después de competir)\s*·?\s*/i, "");
      lbl = (dist > 0 ? (dist === 1 ? "Víspera de competir" : `A ${dist} días de competir`) : "Después de competir") + (lbl ? ` · ${lbl}` : "");
    }
    return `<article class="day"${ck(d, t)} style="--c:var(${t === "match" ? "--danger" : t === "rec" || t === "light" ? "--f-agil" : "--f-fuerza"})">
      <div class="day-head"><div><div class="label">${t === "match" ? "🏆 " : ""}${DOW[d]}${hora(d, t)}${lbl ? ` · ${esc(lbl)}` : ""}</div><h3>${esc(t === "match" ? `Competición · ${x.title}` : x.title)}</h3></div><div class="dose">${tag[t][0]}<br>${tag[t][1]}</div></div>
      ${(x.blocks || []).map((b) => `<div class="sec">${esc(b.sec)}</div>${(b.rows || []).map(row).join("")}`).join("")}
      ${x.note ? `<div class="note">${esc(x.note)}</div>` : ""}</article>`;
  }).join("");
  const noFis = !Object.keys(wp.fis || {}).some((d) => !cp.comp.includes(+d));
  return `<div class="banner" style="margin-top:14px;border-left:4px solid var(--danger)">🏆 <b>Semana de competición: ${esc(list)}.</b> ${wkOff ? "La semana que viene" : "Esta semana"} ${other ? "su" : "tu"} plan cambia: sesiones cortas para llegar fresco${cp.first < 6 ? " y recuperación después" : ""}. La semana que viene vuelve el plan normal.</div>
    ${noFis ? `<p class="muted" style="font-size:14px;margin:10px 0 0">${other ? "No ha marcado" : "No has marcado"} días de físico esta semana: solo ${other ? "tiene" : "tienes"} la activación antes de competir.</p>` : ""}${cards}`;
}

// =====================================================================
//  CHECK POR EJERCICIO: el atleta marca cada ejercicio al terminarlo para saber por cuál va.
//  Se guarda en su móvil y en su ficha (ex_checks) para que el entrenador lo vea en su plan.
// =====================================================================
const CK_KEY = "zeben-ck";
const ckLoad = () => { try { return JSON.parse(localStorage.getItem(CK_KEY) || "{}") || {}; } catch (_) { return {}; } };
let CK = ckLoad(), ckMerged = null, ckTimer = null, ckFetched = {};
// Estado de cada ejercicio: 1 = hecho · "a" = adaptado · "x:motivo" = no pudo. En la ficha va en la clave (id#estado) para que el valor sea siempre 1.
const CK_WHY = { dolor: "dolor o molestia", material: "sin material", tiempo: "sin tiempo" };
const ckParse = (o) => { const r = {}; Object.keys(o || {}).forEach((k) => { const i = k.lastIndexOf("#"); if (i > 0) r[k.slice(0, i)] = k.slice(i + 1); else if (o[k]) r[k] = o[k] === 1 || o[k] === true ? 1 : o[k]; }); return r; };
const ckLabel = (v, ro) => v === 1 ? "✓ Hecho" : v === "a" ? "≈ Adaptado" : String(v).startsWith("x") ? `✗ ${ro ? "No pudo" : "No pude"}${CK_WHY[String(v).slice(2)] ? " · " + CK_WHY[String(v).slice(2)] : ""}` : "";
const ckCls = (v) => v === "a" ? "ck-a" : String(v || "").startsWith("x") ? "ck-x" : "";
function ckSave() {
  try { const ks = Object.keys(CK); if (ks.length > 600) ks.slice(0, ks.length - 600).forEach((k) => delete CK[k]); localStorage.setItem(CK_KEY, JSON.stringify(CK)); } catch (_) {}
  if (!me || me.is_admin) return;   // el entrenador prueba en su móvil; lo del atleta se sube a su ficha
  clearTimeout(ckTimer);
  ckTimer = setTimeout(() => {
    const mine = Object.keys(CK).filter((k) => k.startsWith(me.id + "|")).slice(-250), out = {};
    mine.forEach((k) => (out[k + (CK[k] === 1 ? "" : "#" + CK[k])] = 1));
    rpc("save_ex_checks", { p_data: out }).then(() => { me.ex_checks = out; }).catch(() => {});
  }, 1200);
}
function ckCount(art) {
  const rows = [...art.querySelectorAll(".ex[data-ckid]")], n = rows.filter((x) => x.classList.contains("ck-on")).length;
  const na = rows.filter((x) => x.classList.contains("ck-a")).length, nx = rows.filter((x) => x.classList.contains("ck-x")).length, ro = !!art.dataset.ckro;
  const c = art.querySelector(".ck-count");
  if (c) { c.textContent = `${ro ? art.dataset.ckro + ": " : ""}${n}/${rows.length} ${na || nx ? "marcados" : "ejercicios hechos"}${na ? ` · ${na} adaptado${na > 1 ? "s" : ""}` : ""}${nx ? ` · ${nx} sin poder hacer` : ""}`; c.classList.toggle("all", n === rows.length && n > 0); c.classList.toggle("warn", nx > 0); }
  return [n, rows.length, n - nx];
}
function ckPaint(row, v, ro) {
  row.classList.toggle("ck-on", !!v); row.classList.remove("ck-a", "ck-x"); if (ckCls(v)) row.classList.add(ckCls(v));
  row.querySelectorAll(".ex-ck,.ck-opts").forEach((x) => x.remove());
  if (ro) return row.insertAdjacentHTML("beforeend", v ? `<span class="ex-ck ro">${ckLabel(v, true)}</span>` : `<span class="ex-ck ro off">Sin marcar</span>`);
  row.insertAdjacentHTML("beforeend", v ? `<button type="button" class="ex-ck" data-exck="0" aria-pressed="true" aria-label="${ckLabel(v)}. Toca para desmarcar">${ckLabel(v)}</button>`
    : `<div class="ck-opts"><button type="button" class="ex-ck" data-exck="1" aria-pressed="false">Marcar hecho</button><button type="button" class="ex-ck alt" data-exck="a">≈ Adaptado</button><button type="button" class="ex-ck alt" data-exck="x">✗ No pude</button></div>`);
}
function exChecks() {
  if (me && !me.is_admin && me.ex_checks && ckMerged !== me.id) { ckMerged = me.id; if (typeof me.ex_checks === "object") { const p = ckParse(me.ex_checks); Object.keys(CK).forEach((k) => { if (k.startsWith(me.id + "|") && !(k in p)) delete CK[k]; }); Object.keys(p).forEach((k) => (CK[k] = p[k])); } }
  document.querySelectorAll("article.day[data-ck]").forEach((art) => {
    const base = art.dataset.ck, ro = !!art.dataset.ckro, seen = {};
    const src = ro ? ckParse((viewAs && viewAs.ex_checks) || {}) : CK;
    const rows = [...art.querySelectorAll(".ex")].filter((x) => x.querySelector(".n") && !x.classList.contains("gone"));
    if (!rows.length) return;
    rows.forEach((row) => {
      const name = row.querySelector(".n").textContent.trim(); seen[name] = (seen[name] || 0) + 1;
      const id = `${base}|${name}|${seen[name]}`;
      row.dataset.ckid = id; ckPaint(row, src[id] || 0, ro);
    });
    const head = art.querySelector(".day-head > div");
    if (head) head.insertAdjacentHTML("beforeend", `<div class="ck-count" aria-live="polite"></div>`);
    ckCount(art);
  });
  // Entrenador en el plan de un atleta: trae sus checks al momento (como mucho cada 15 s)
  if (me?.is_admin && viewAs && document.querySelector("article.day[data-ckro]")) {
    const id = viewAs.id, now = Date.now();
    if (!ckFetched[id] || now - ckFetched[id] > 15000) {
      ckFetched[id] = now;
      q(sb.from("profiles").select("ex_checks").eq("id", id).maybeSingle()).then((r) => {
        const v = r?.ex_checks || {}; if (!viewAs || viewAs.id !== id) return;
        if (JSON.stringify(v) !== JSON.stringify(viewAs.ex_checks || {})) { viewAs.ex_checks = v; const al = athletes?.find?.((x) => x.id === id); if (al) al.ex_checks = v; if (tab === "plan") renderPlan(); }
      }).catch(() => {});
    }
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-exck],[data-ckwhy]"); if (!b) return;
  const row = b.closest(".ex"), art = b.closest("article.day"), id = row?.dataset.ckid; if (!id) return;
  const k = b.dataset.exck;
  if (k === "x") {   // No pude: elige el motivo
    const o = row.querySelector(".ck-opts"); if (!o) return;
    o.innerHTML = `<span class="ck-q">¿Por qué?</span>${Object.keys(CK_WHY).map((w) => `<button type="button" class="ex-ck alt" data-ckwhy="${w}">${CK_WHY[w][0].toUpperCase() + CK_WHY[w].slice(1)}</button>`).join("")}<button type="button" class="ex-ck alt" data-ckwhy="back" aria-label="Volver">✕</button>`;
    return;
  }
  let v = b.dataset.ckwhy ? (b.dataset.ckwhy === "back" ? null : "x:" + b.dataset.ckwhy) : k === "0" ? 0 : k === "a" ? "a" : 1;
  if (v === null) return ckPaint(row, 0, false);
  if (v) CK[id] = v; else delete CK[id]; ckSave();
  ckPaint(row, v, false);
  const [n, t, real] = ckCount(art);
  const w = document.querySelector('.wk[data-dow][aria-pressed="true"] small');
  if (v && n === t) { if (w && !/hecho/.test(w.textContent)) w.textContent = "a medias"; const d = art.querySelector("[data-done]"); if (real > 0 && d && d.getAttribute("aria-pressed") !== "true") { toast("¡Sesión terminada! Marcada como hecha ✓"); d.click(); } }
  else { if (w && !/hecho/.test(w.textContent)) w.textContent = n ? "a medias" : "entreno";
    if (v) { const nx = [...art.querySelectorAll(".ex[data-ckid]:not(.ck-on)")][0]; if (nx) nx.scrollIntoView({ behavior: "smooth", block: "center" }); } }
});

// =====================================================================
//  CAMBIAR EJERCICIO (el atleta, desde su plan): otras opciones que trabajan lo mismo
// =====================================================================
const swapKeyOf = (name) => plain(name).slice(0, 80);
function mySwapOf(who, name) { const m = who?.my_swaps; return m && m[swapKeyOf(name)] || null; }
// Grupo de ejercicios del mismo tipo: su familia; si no, la familia, isometría o activación que lo contenga
const baseName = (n) => String(n || "").replace(/ \(\d+\.º\)$/, "");
function swapPool(name) {
  name = baseName(name);
  const p = plain(name), has = (pool) => pool.some((x) => plain(x.n) === p);
  const f = famOf(name, planProg); if (f) return [...f.pool, ...(f.more || [])];
  const g = FAMILIES.find((x) => has(x.pool) || has(x.more || [])); if (g) return [...g.pool, ...(g.more || [])];
  for (const set of Object.values(ISO)) for (const pool of Object.values(set)) if (has(pool)) return pool;
  const act = ACTIV.map((x) => ({ n: x[0], c: x[1] })); if (has(act)) return act;
  if (COMP_NAMES.has(p)) return has(COMP_STR) ? COMP_STR : COMP_ACT;   // semana de competición
  return [];
}
function swapOptions(name) {
  name = baseName(name);
  const hm = curWho?.week_plan?.home;
  if (hm?.on && ![6, 7].includes(planProg)) {   // entrena en casa: solo lo que puede hacer con su material
    const eq = Array.isArray(hm.eq) ? hm.eq : [], seen = new Set([plain(name)]);
    return [...homeCands(name, eq, planProg), ...swapPool(name).filter((x) => eqOk(x.n, eq, x.c))].filter((x) => { const k = plain(x.n); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 24);
  }
  const pool = swapPool(name); if (!pool.length) return [];
  return pool.filter((x) => plain(x.n) !== plain(name) && !(planProg === 5 && x.no5) && !(planProg === 1 && /(salto|caida).*cajon/.test(plain(x.n)))).slice(0, 24);
}
function swapBtn(orig, swapped) {
  if (!swapped && !me?.is_admin && !swapOptions(orig).length) return "";   // el entrenador siempre puede poner uno personalizado
  return `<button type="button" class="vid-edit" data-swapex="${esc(orig)}" aria-label="Cambiar este ejercicio por otro">⇄ ${swapped ? "Cambiado" : "Cambiar"}</button>`;
}
const swRoot = document.createElement("div"); document.body.appendChild(swRoot);
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-swapex],[data-swpick],[data-swreset],[data-swclose],[data-swcustom],[data-swdose],[data-cxdel]"); if (!b) return;
  if (b.dataset.cxdel != null) {   // borrar de «Tus ejercicios» (no se quita a quien ya lo tenga puesto)
    if (!me?.is_admin) return; const n = b.dataset.cxdel; b.disabled = true;
    try { await q(sb.from("custom_ex").delete().eq("name", n)); CUSTOM_EX = CUSTOM_EX.filter((x) => x.n !== n); b.closest(".row")?.remove(); toast("Borrado de tus ejercicios"); }
    catch (err) { b.disabled = false; toast(err.message || "No se ha podido borrar"); }
    return;
  }
  const who = me.is_admin && viewAs && tab === "plan" ? viewAs : me;
  if (b.dataset.swclose) { swRoot.innerHTML = ""; return; }
  if (b.dataset.swapex != null) {
    const orig = b.dataset.swapex, cur = mySwapOf(who, orig), opts = swapOptions(orig);
    swRoot.innerHTML = `<div class="ve-back" data-swclose="1"></div><div class="ve-sheet" role="dialog" aria-modal="true" aria-label="Cambiar ejercicio" style="max-height:85vh;overflow:auto">
      <h3 style="margin:0">Cambiar ejercicio o series</h3>
      <p class="muted" style="font-size:13px;margin:6px 0 10px">En el plan: <b>${esc(orig)}</b>. Elige otro que trabaja lo mismo (por ejemplo, si no tienes la máquina o te molesta). Se cambia en todas las semanas.</p>
      ${me.is_admin ? `<div style="border:1px solid var(--line);border-radius:14px;padding:12px;margin-bottom:14px">
      <label class="label" for="sw-d" style="display:block;margin:0 0 4px">🔢 Series y repeticiones</label>
      <input id="sw-d" maxlength="40" placeholder="Ej.: 3 × 10 · 4 × 30 s · 3 × 8 por pierna" value="${esc(cur?.d || "")}" style="font-size:16px;width:100%;box-sizing:border-box">
      <label class="label" for="sw-s" style="display:block;margin:10px 0 4px">↔️ ¿Por cada lado?</label>
      <select id="sw-s" style="font-size:16px;width:100%">${[["", "Automático (lo decide la app)"], ["pierna", "Cada pierna"], ["brazo", "Cada brazo"], ["mano", "Cada mano"], ["lado", "Cada lado"], ["no", "No poner «cada lado»"]].map(([v, t]) => `<option value="${v}" ${(cur?.s || "") === v ? "selected" : ""}>${t}</option>`).join("")}</select>
      <button class="btn" style="margin-top:8px;width:100%" data-swdose="${esc(orig)}">Guardar series y lado${cur?.n ? "" : " (mismo ejercicio)"}</button>
      <p class="muted" style="font-size:12px;margin:6px 0 0">Vacío = las del plan. Si además eliges otro ejercicio abajo o pones uno personalizado, se guardan con estas series.</p></div>
      <h3 style="margin:0 0 8px;font-size:16px">⇄ Cambiar por otro ejercicio</h3>` : ""}
      ${me.is_admin && CUSTOM_EX.length ? `<div style="margin-bottom:14px">
        <h3 style="margin:0 0 8px;font-size:16px">⭐ Tus ejercicios</h3>
        <div style="display:grid;gap:8px">${CUSTOM_EX.map((o) => `<div class="row" style="gap:6px;align-items:stretch"><button class="btn ghost" style="flex:1;text-align:left;white-space:normal;${cur && plain(cur.n) === plain(o.n) ? "border:2px solid var(--ball-deep)" : ""}" data-swpick="${esc(o.n)}" data-swc="${esc(o.c || "")}" data-swv="${esc(o.v || "")}" data-orig="${esc(orig)}"><b>${esc(o.n)}</b>${o.v ? " ▶" : ""}${o.c ? `<br><span class="muted" style="font-size:13px;font-weight:500">${esc(o.c)}</span>` : ""}</button><button class="btn ghost sm" data-cxdel="${esc(o.n)}" aria-label="Borrar ${esc(o.n)} de tus ejercicios">✕</button></div>`).join("")}</div></div>` : ""}
      <div style="display:grid;gap:8px">${opts.map((o) => `<button class="btn ghost" style="text-align:left;white-space:normal;${cur && plain(cur.n) === plain(o.n) ? "border:2px solid var(--ball-deep)" : ""}" data-swpick="${esc(o.n)}" data-swc="${esc(o.c || "")}" data-orig="${esc(orig)}"><b>${esc(o.n)}</b><br><span class="muted" style="font-size:13px;font-weight:500">${esc(o.c || "")}</span></button>`).join("") || `<p class="muted">No hay alternativas para este ejercicio.</p>`}</div>
      ${me.is_admin ? `<div style="margin-top:16px;border-top:1px solid var(--line);padding-top:12px">
        <h3 style="margin:0;font-size:16px">✍️ Ejercicio personalizado</h3>
        <p class="muted" style="font-size:13px;margin:4px 0 8px">Escribe tú el ejercicio y, si quieres, pega el enlace del vídeo de ejemplo (YouTube, Instagram, TikTok, Vimeo o Google Drive).</p>
        <div style="display:grid;gap:8px">
          <input id="swc-n" maxlength="80" placeholder="Nombre del ejercicio" value="${esc(cur?.own ? cur.n : "")}" style="font-size:16px">
          <input id="swc-c" maxlength="200" placeholder="Indicaciones (opcional): cómo hacerlo" value="${esc(cur?.own ? cur.c || "" : "")}" style="font-size:16px">
          <input id="swc-v" type="url" inputmode="url" maxlength="300" placeholder="Enlace del vídeo (opcional)" value="${esc(cur?.own ? cur.v || "" : "")}" style="font-size:16px">
          <button class="btn" data-swcustom="${esc(orig)}">Poner este ejercicio</button>
        </div></div>` : ""}
      <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">${cur ? `<button class="btn" data-swreset="${esc(orig)}">${cur.n ? "Volver al ejercicio y series originales" : "Volver a las series del plan"}</button>` : ""}<button class="btn ghost" data-swclose="1">Cancelar</button></div></div>`;
    return;
  }
  const dIn = () => ($("#sw-d")?.value || "").replace(/[<>]/g, "").trim().slice(0, 40);
  const sIn = () => { const v = $("#sw-s")?.value || ""; return ["pierna", "brazo", "mano", "lado", "no"].includes(v) ? v : ""; };
  if (b.dataset.swdose != null) {
    const orig = b.dataset.swdose, m = { ...(who.my_swaps || {}) }, k = swapKeyOf(orig), dd = dIn();
    const ss = sIn();
    if (!dd && !ss && !m[k]) { toast("Escribe las series y repeticiones o elige el lado"); $("#sw-d")?.focus(); return; }
    m[k] = { ...(m[k] || {}) }; if (dd) m[k].d = dd; else delete m[k].d; if (ss) m[k].s = ss; else delete m[k].s;
    if (!m[k].n && !m[k].d && !m[k].s && !m[k].own) delete m[k];   // sin cambios: vuelve al plan
    await saveSwaps(who, m, b, dd || ss ? "Guardado" : "Vuelve lo del plan"); return;
  }
  if (b.dataset.swcustom != null) {
    const orig = b.dataset.swcustom, n = ($("#swc-n")?.value || "").replace(/[<>]/g, "").trim().slice(0, 80);
    const c = ($("#swc-c")?.value || "").replace(/[<>]/g, "").trim().slice(0, 200), v = ($("#swc-v")?.value || "").trim();
    if (!n) { toast("Escribe el nombre del ejercicio"); $("#swc-n")?.focus(); return; }
    if (v && !VID_OK.test(v)) { toast("El enlace del vídeo tiene que ser de YouTube, Instagram, TikTok, Vimeo o Google Drive"); $("#swc-v")?.focus(); return; }
    const m = { ...(who.my_swaps || {}) }, dd = dIn(); m[swapKeyOf(orig)] = { n, c, own: 1, ...(v ? { v: v.slice(0, 300) } : {}), ...(dd ? { d: dd } : {}), ...(sIn() ? { s: sIn() } : {}) };
    // a tu biblioteca (para elegirlo con otros atletas) y su vídeo, por nombre, para todos
    q(sb.from("custom_ex").upsert({ name: n, cue: c || null, video: v ? v.slice(0, 300) : null })).then(() => { CUSTOM_EX = [...CUSTOM_EX.filter((x) => plain(x.n) !== plain(n)), { n, c, v }].sort((a, z) => a.n.localeCompare(z.n)); }).catch(() => toast("Se ha puesto, pero no se ha podido guardar en «Tus ejercicios»"));
    if (v) { const vk = vKey(null, n); VIDS[vk] = v; q(sb.from("video_links").upsert({ q: vk, url: v, updated_at: new Date().toISOString() })).catch(() => {}); }
    await saveSwaps(who, m, b, "Ejercicio personalizado puesto y guardado en «Tus ejercicios»");
    return;
  }
  const orig = b.dataset.orig ?? b.dataset.swreset, m = { ...(who.my_swaps || {}) }, k = swapKeyOf(orig);
  if (b.dataset.swpick != null) { const dd = dIn(); m[k] = { n: b.dataset.swpick.slice(0, 80), c: (b.dataset.swc || "").slice(0, 200), ...(b.dataset.swv && VID_OK.test(b.dataset.swv) ? { v: b.dataset.swv.slice(0, 300) } : {}), ...(dd ? { d: dd } : {}), ...(sIn() ? { s: sIn() } : {}) }; } else delete m[k];
  await saveSwaps(who, m, b, b.dataset.swpick != null ? "Ejercicio cambiado" : "Vuelve el ejercicio original");
});
async function saveSwaps(who, m, b, msg) {
  if (b) b.disabled = true;
  try {
    await rpc("save_my_swaps", { p_user: who.id, p_swaps: m });
    who.my_swaps = m; if (who !== me && who.id === me.id) me.my_swaps = m;
    const al = typeof athletes !== "undefined" && athletes.find((x) => x.id === who.id); if (al) al.my_swaps = m;
    swRoot.innerHTML = ""; toast(msg); renderPlan();
  } catch (err) { if (b) b.disabled = false; toast(/Demasiados/.test(err.message || "") ? "Hay demasiadas notas o cambios para este atleta: borra alguno" : err.message || "No se ha podido guardar"); }
}
// Quitar / volver a poner un ejercicio y notas del entrenador
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-exdel],[data-exnote],[data-exnsave],[data-exnclear]"); if (!b || !me?.is_admin || !viewAs) return;
  const who = viewAs, m = { ...(who.my_swaps || {}) };
  if (b.dataset.exdel != null) {
    const k = "~x:" + swapKeyOf(b.dataset.exdel), on = !m[k];
    if (on) m[k] = 1; else delete m[k];
    await saveSwaps(who, m, b, on ? `Quitado del plan de ${who.name.split(" ")[0]}` : "Vuelve a estar en su plan"); return;
  }
  if (b.dataset.exnote != null) {
    const orig = b.dataset.exnote, cur = exNoteOf(orig, who);
    swRoot.innerHTML = `<div class="ve-back" data-swclose="1"></div><div class="ve-sheet" role="dialog" aria-modal="true" aria-label="Nota del ejercicio">
      <h3 style="margin:0">Nota para ${esc(who.name.split(" ")[0])}</h3>
      <p class="muted" style="font-size:13px;margin:6px 0 10px"><b>${esc(orig)}</b>. La verá debajo del ejercicio, en todas las semanas.</p>
      <textarea id="exn-t" maxlength="200" rows="4" style="width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:12px;padding:10px;font:500 16px var(--body);background:var(--surface);color:var(--fg)" placeholder="Ej.: baja más lento, 3 s en la bajada">${esc(cur)}</textarea>
      <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn" data-exnsave="${esc(orig)}">Guardar nota</button>${cur ? `<button class="btn ghost" data-exnclear="${esc(orig)}">Borrar nota</button>` : ""}<button class="btn ghost" data-swclose="1">Cancelar</button></div></div>`;
    setTimeout(() => document.getElementById("exn-t")?.focus(), 50); return;
  }
  const orig = b.dataset.exnsave ?? b.dataset.exnclear, k = "~n:" + swapKeyOf(orig);
  const t = b.dataset.exnsave != null ? (document.getElementById("exn-t")?.value || "").trim().slice(0, 200) : "";
  if (t) m[k] = t; else delete m[k];
  await saveSwaps(who, m, b, t ? "Nota guardada" : "Nota borrada");
});

// =====================================================================
//  FOTO DE PERFIL: cada atleta pone la imagen que quiera en su círculo
//  Se recorta cuadrada y se reduce en el móvil (JPEG ~25 KB) antes de guardarla.
// =====================================================================
const AV_OK = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const avOk = (a) => typeof a?.avatar === "string" && a.avatar.length < 120000 && AV_OK.test(a.avatar);
function avatarHTML(a, size) {
  const st = size ? `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px;` : "";
  return avOk(a) ? `<span class="avatar" role="img" aria-label="Foto de ${esc(a.name || "")}" style="${st}background:url('${a.avatar}') center/cover no-repeat;"></span>`
    : `<span class="avatar" style="${st}">${esc(initials(a?.name))}</span>`;
}
function setWhoAvatar() {
  const w = $("#who"); if (!w) return;
  if (avOk(me)) { w.textContent = ""; w.style.background = `url('${me.avatar}') center/cover no-repeat`; }
  else { w.style.background = ""; w.textContent = initials(me.name); }
}
function avatarEditHTML(a) {
  return `<div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
    <label class="btn ghost sm" style="cursor:pointer">📷 ${avOk(a) ? "Cambiar mi foto" : "Poner mi foto"}<input type="file" accept="image/*" data-avfile="${esc(a.id)}" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none"></label>
    ${avOk(a) ? `<button class="btn ghost sm" data-avdel="${esc(a.id)}">Quitar foto</button>` : ""}</div>`;
}
async function shrinkPhoto(file) {
  // data: (la política de seguridad de la app no deja cargar blob:)
  const url = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = ko; r.readAsDataURL(file); });
  {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const side = Math.min(img.naturalWidth, img.naturalHeight), sx = (img.naturalWidth - side) / 2, sy = (img.naturalHeight - side) / 2;
    const c = document.createElement("canvas"); c.width = c.height = 320;
    c.getContext("2d").drawImage(img, sx, sy, side, side, 0, 0, 320, 320);
    let q = 0.82, out = c.toDataURL("image/jpeg", q);
    while (out.length > 110000 && q > 0.4) { q -= 0.1; out = c.toDataURL("image/jpeg", q); }
    return out;
  }
}
async function saveAvatar(id, data) {
  await rpc("save_avatar", { p_user: id, p_data: data });
  if (id === me.id) { me.avatar = data; setWhoAvatar(); }
  const al = typeof athletes !== "undefined" && athletes.find((x) => x.id === id); if (al) al.avatar = data;
}
document.addEventListener("change", async (e) => {
  const inp = e.target.closest?.("[data-avfile]"); if (!inp || !inp.files?.[0]) return;
  const f = inp.files[0];
  if (!/^image\//.test(f.type || "image/")) { toast("Elige una imagen"); return; }
  try { toast("Subiendo foto…"); await saveAvatar(inp.dataset.avfile, await shrinkPhoto(f)); toast("Foto guardada"); go(tab); }
  catch (err) { toast(err?.message || "No se ha podido guardar la foto"); }
  inp.value = "";
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-avdel]"); if (!b) return;
  b.disabled = true;
  try { await saveAvatar(b.dataset.avdel, null); toast("Foto quitada"); go(tab); } catch (err) { b.disabled = false; toast(err.message || "No se ha podido quitar"); }
});
