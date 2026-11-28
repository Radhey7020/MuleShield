/* MuleShield dashboard. Plain JavaScript, no build step.
   Talks to the API on the same address it is served from. */

const state = { caseId: null, txnId: null, highlight: new Set() };
let cy = null;

// ---------------------------------------------------------------- helpers
// h("div", {class: "x", onclick: fn}, child, child...) -> element. Text is always inserted as text (safe).
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  kids.flat().forEach(c => { if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(c)); });
  return e;
}
const $ = id => document.getElementById(id);
const fmtMoney = n => "₹" + Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 });
const fmtTime = iso => iso.slice(5, 10) + " " + iso.slice(11, 19);
const clock = iso => iso.slice(11, 19);
const shortAcc = a => a.replace("@upi", "");
const ACTION_LABEL = { approve: "Approved", warn: "Warned", block: "Blocked (sim.)" };
const ACTION_COLOUR = { approve: "#1f8a5b", warn: "#e0a030", block: "#b3261e" };
const HOLD_LABEL = { normal: "normal", watch: "watch", flagged_for_review: "flagged for review", lien_simulated: "simulated lien" };
const bandOf = s => (s <= 40 ? "approve" : s <= 75 ? "warn" : "block");

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, opts.body ? { method: "POST", headers: { "content-type": "application/json" }, ...opts, body: JSON.stringify(opts.body) } : opts);
  } catch (e) {
    showBanner("Can't reach the API. Start it with:  cd api && python -m uvicorn main:app   then open http://127.0.0.1:8000");
    throw e;
  }
  if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
  hideBanner();
  return res.json();
}
function showBanner(t) { const b = $("banner"); b.textContent = t; b.hidden = false; }
function hideBanner() { $("banner").hidden = true; }

// What each kind of flag means, in everyday words. Matched against the reason sentences from the detectors.
const KINDS = [
  { key: "fanout", re: /sent money to \d+ different accounts/, title: "Money split across many accounts",
    plain: "One account received money and, within minutes, split it into small transfers to many other accounts. Splitting makes stolen money harder to trace and keeps each transfer under alarm limits." },
  { key: "fanin", re: /collected money from|received payments from \d+ different/, title: "Many payers, one collector",
    plain: "Many different accounts paid the same account within minutes, and that account passed the money on. This is how money from many scam victims gets gathered in one place." },
  { key: "circular", re: /moving in a circle/, title: "Money going in circles",
    plain: "The same money travelled through a loop of accounts and came back. Looping hides where the money started." },
  { key: "shared", re: /shares one (device|IP)/, title: "Many accounts, one device",
    plain: "Several accounts that look separate are all used from the same device or network. One person or group is probably running them." },
  { key: "dormant", re: /inactive for|woke up/, title: "Sleeping account suddenly active",
    plain: "An account that had been silent for months suddenly received a large payment and sent it on. Mule networks often reuse old, forgotten accounts." },
  { key: "ml", re: /^ML model/, title: "Flagged by the ML model",
    plain: "The machine-learning model judged this payment to look like known mule behaviour." },
];
function kindsOf(reasons) { return KINDS.filter(k => reasons.some(r => k.re.test(r))); }
// Reasons repeat as a pattern grows ("sent to 10 accounts", "sent to 11 accounts"...). Keep the latest of each kind.
function uniqueReasons(list) {
  const latest = new Map();
  list.forEach(r => latest.set(r.replace(/\d[\d,.]*%?/g, "#"), r));
  return [...latest.values()];
}
const SIGNAL = {
  sender_fan_in: ["Accounts that paid the sender (last 5 min)", v => v],
  sender_fan_out: ["Accounts the sender paid (last 5 min)", v => v],
  sender_pass_through: ["Share of received money the sender passed on", v => Math.round(v * 100) + "%"],
  receiver_fan_in: ["Accounts that paid the receiver (last 5 min)", v => v],
  max_accounts_on_shared_infra: ["Most accounts seen on one shared device or IP", v => v],
  in_cycle: ["Money returning in a loop", v => (v ? "yes" : "no")],
  receiver_inactive_days: ["Days the receiver was silent before this", v => v],
  ml_probability: ["ML model: chance this is a mule payment", v => Math.round(v * 100) + "%"],
};

function meter(score) {
  const b = bandOf(score);
  return h("div", { class: "meter" }, h("span", { class: "bar" }, h("i", { style: `width:${score}%;background:${ACTION_COLOUR[b]}` })), h("b", {}, String(score)));
}

// ------------------------------------------------------------------ hero story (animated, 4 steps)
(function heroStory() {
  const NS = "http://www.w3.org/2000/svg", svg = document.querySelector(".hero-art svg");
  if (!svg) return;
  const fig = svg.closest(".hero-art"), lines = svg.querySelector(".art-lines"), nodes = svg.querySelector(".art-nodes"), dots = svg.querySelector(".art-dots");
  const add = (parent, tag, attrs) => { const e = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); parent.append(e); return e; };
  const V = [34, 115], H = [118, 115], O = [316, 115], M = Array.from({ length: 6 }, (_, i) => [214, 30 + i * 34]);
  const L = { vh: [add(lines, "line", { x1: V[0], y1: V[1], x2: H[0], y2: H[1], class: "vh" })], hm: [], mo: [] };
  M.forEach(m => { L.hm.push(add(lines, "line", { x1: H[0], y1: H[1], x2: m[0], y2: m[1], class: "hm" })); L.mo.push(add(lines, "line", { x1: m[0], y1: m[1], x2: O[0], y2: O[1], class: "mo" })); });
  add(nodes, "circle", { cx: V[0], cy: V[1], r: 10, class: "victim" });
  add(nodes, "circle", { cx: H[0], cy: H[1], r: 12, class: "hub" });
  M.forEach(m => add(nodes, "circle", { cx: m[0], cy: m[1], r: 6, class: "mule" }));
  add(nodes, "circle", { cx: O[0], cy: O[1], r: 12, class: "out" });

  const STEPS = [
    { t: "A scammer tricks someone", d: "A victim is fooled into sending money to an account the scammer controls (the hub).", on: ["vh"], flows: [[V, H]] },
    { t: "The money is split up", d: "Within seconds the hub spreads it across many small \"mule\" accounts, so no single payment looks big.", on: ["vh", "hm"], flows: M.map(m => [H, m]) },
    { t: "It is gathered and cashed out", d: "The mules pass it on to one cash-out account, where it disappears for good.", on: ["vh", "hm", "mo"], flows: M.map(m => [m, O]) },
    { t: "MuleShield sees the pattern", d: "It notices one account paying many others, then many forwarding to one. It warns or blocks the payments (simulated).", on: ["vh", "hm", "mo"], flows: [], caught: true },
  ];
  const tabs = $("story-steps"), cap = $("story-cap"); let cur = 0, timer = null;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function show(i) {
    cur = i; const s = STEPS[i];
    Object.entries(L).forEach(([k, arr]) => arr.forEach(e => { e.classList.toggle("on", s.on.includes(k)); e.classList.toggle("bad", !!s.caught); }));
    fig.classList.toggle("caught", !!s.caught);
    dots.replaceChildren(); s.dotEls = s.flows.map(f => add(dots, "circle", { r: 3.2, class: "dot" }));
    cap.replaceChildren(h("b", {}, s.t + ". "), s.d);
    [...tabs.children].forEach((b, j) => { b.classList.toggle("on", j === i); b.setAttribute("aria-selected", j === i); });
  }
  STEPS.forEach((s, i) => tabs.append(h("button", { type: "button", role: "tab", class: "stab", title: s.t, onclick: () => { stop(); show(i); } }, String(i + 1))));
  function next() { show((cur + 1) % STEPS.length); }
  function stop() { clearInterval(timer); timer = null; }
  function frame(ts) {
    const s = STEPS[cur], p = (ts % 1500) / 1500;
    (s.dotEls || []).forEach((d, k) => { const [a, b] = s.flows[k]; d.setAttribute("cx", a[0] + (b[0] - a[0]) * p); d.setAttribute("cy", a[1] + (b[1] - a[1]) * p); });
    requestAnimationFrame(frame);
  }
  show(0);
  if (!reduce) { timer = setInterval(next, 4800); requestAnimationFrame(frame); }
  else { dots.replaceChildren(); }
})();

// ------------------------------------------------------------------ summary
function renderVerdict(s) {
  const el = $("verdict"); if (!el) return;
  el.replaceChildren(
    h("div", { class: "v-icon", "aria-hidden": "true" }, "\u2713"),
    h("div", { class: "v-text" },
      h("h2", {}, `MuleShield checked ${s.transactions.toLocaleString("en-IN")} payments and found ${s.open_cases} suspicious ${s.open_cases === 1 ? "group" : "groups"} of accounts.`),
      h("p", {}, `${s.blocked.toLocaleString("en-IN")} payments were blocked and ${s.warned.toLocaleString("en-IN")} were warned (all simulated). Start with step 1 below: pick a case to see what happened.`)),
    h("a", { class: "btn primary", href: "#cases" }, "See the cases \u2193"));
}

function renderStats(s) {
  const held = Object.values(s.accounts_on_hold).reduce((a, b) => a + b, 0);
  const tiles = [
    ["Payments checked", s.transactions, "teal", "all scored one by one"], ["Approved", s.approved, "ok", "score 0-40"],
    ["Warned and held", s.warned, "warn", "score 41-75"], ["Blocked (simulated)", s.blocked, "bad", "score 76-100"],
    ["Cases to review", s.open_cases, "bad", "groups of linked accounts"], ["Accounts on hold", held, "warn", "simulated, not real"],
  ];
  $("stats").replaceChildren(...tiles.map(([l, n, c, sub]) =>
    h("div", { class: "tile " + c }, h("div", { class: "l" }, h("i"), l), h("div", { class: "n" }, n.toLocaleString("en-IN")), h("div", { class: "s" }, sub))));
  $("foot").textContent = s.engine_ms_median === null ? "" :
    `Scoring time per payment: ${s.engine_ms_median} ms median, ${s.engine_ms_p95} ms at the 95th percentile. This is engine time only, not network or database time.`;
}

// ------------------------------------------------------------------ cases
function caseTitle(c) {
  const ks = kindsOf(c.reasons);
  return ks.length ? ks[0].title + (ks.length > 1 ? ` (+${ks.length - 1} more sign${ks.length > 2 ? "s" : ""})` : "") : "Suspicious activity";
}

function renderCases(cases) {
  const box = $("cases");
  if (!cases.length) { box.replaceChildren(h("div", { class: "empty" }, "No open cases.")); return; }
  box.replaceChildren(...cases.map(c =>
    h("div", { class: "case" + (c.id === state.caseId ? " sel" : ""), onclick: () => selectCase(c.id), tabindex: "0",
               onkeydown: e => { if (e.key === "Enter") selectCase(c.id); } },
      h("div", { class: "row" },
        h("span", { class: "badge " + c.severity }, c.severity === "high" ? "High risk" : "Suspicious"),
        h("span", { class: "badge status" }, c.status.replace("_", " "))),
      h("div", { class: "t" }, caseTitle(c)),
      h("div", { class: "meta" }, `${c.accounts.length} accounts · ${c.txn_count} payments`),
      meter(c.max_score))));
}

async function selectCase(id) {
  state.caseId = id; state.txnId = null;
  const c = await api("/alerts/" + id);
  state.highlight = new Set(c.accounts);
  renderCaseDetail(c);
  // centre the graph on the account that appears in the most payments of this case
  const count = {};
  c.transactions.forEach(t => { count[t.sender] = (count[t.sender] || 0) + 1; count[t.receiver] = (count[t.receiver] || 0) + 1; });
  const centre = Object.keys(count).sort((a, b) => count[b] - count[a])[0] || c.accounts[0];
  await drawGraph(centre);
  refresh();
}

function renderCaseDetail(c) {
  const ks = kindsOf(c.reasons), txns = c.transactions.slice().sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const setStatus = status => async () => { await api("/alerts/" + c.id, { method: "PATCH", body: { status } }); await selectCase(c.id); };
  const notes = h("textarea", { placeholder: "Investigator notes", "aria-label": "Investigator notes" }); notes.value = c.notes || "";
  $("detail-title").textContent = "3. Why it was flagged";
  $("detail").replaceChildren(
    h("div", {}, h("span", { class: "badge " + c.severity }, c.severity === "high" ? "High risk" : "Suspicious"), " ",
      h("span", { class: "badge status" }, c.status.replace("_", " "))),
    h("div", { class: "title" }, caseTitle(c)),
    h("div", { class: "muted" }, `Highest risk score ${c.max_score} of 100, across ${c.txn_count} payments and ${c.accounts.length} accounts`),
    ks.length ? h("div", { class: "plain" }, h("b", {}, "In plain words: "), ks[0].plain) : null,
    h("h3", {}, "What happened, in order"),
    h("ol", { class: "timeline" }, txns.slice(0, 6).map(t =>
      h("li", { class: bandOf(t.score) }, h("time", {}, clock(t.timestamp)), h("b", {}, shortAcc(t.sender)), " paid ", h("b", {}, shortAcc(t.receiver)), " " + fmtMoney(t.amount) + " ",
        h("span", { class: "badge " + t.action }, ACTION_LABEL[t.action])))),
    txns.length > 6 ? h("div", { class: "muted" }, `and ${txns.length - 6} more payments`) : null,
    h("h3", {}, "What MuleShield noticed"),
    h("ul", {}, uniqueReasons(c.reasons).map(r => h("li", {}, r))),
    h("h3", {}, `Accounts in this case (${c.accounts.length})`),
    h("div", { class: "chips" }, c.accounts.map(a =>
      h("span", { class: "chip " + (c.account_status[a] || ""), title: HOLD_LABEL[c.account_status[a]] || "", tabindex: "0", onclick: () => drawGraph(a) }, shortAcc(a)))),
    h("h3", {}, "What an investigator can do"),
    h("div", { class: "actions" },
      h("button", { class: "btn small", onclick: setStatus("investigating") }, "Start investigating"),
      h("button", { class: "btn small", onclick: setStatus("closed") }, "Close case"),
      h("button", { class: "btn small", onclick: setStatus("false_positive") }, "Mark as false alarm")),
    h("p", { class: "hint" }, "A false alarm releases the simulated holds on these accounts."),
    notes,
    h("div", { class: "actions" }, h("button", { class: "btn small", onclick: async () => { await api("/alerts/" + c.id, { method: "PATCH", body: { notes: notes.value } }); } }, "Save notes")));
}

// --------------------------------------------------------------- payments
function renderTable(txns) {
  const body = $("tbody");
  if (!txns.length) { body.replaceChildren(h("tr", {}, h("td", { colspan: "7", class: "empty" }, "No payments to show."))); return; }
  body.replaceChildren(...txns.map(t =>
    h("tr", { class: t.txn_id === state.txnId ? "sel" : "", onclick: () => selectTxn(t.txn_id) },
      h("td", {}, fmtTime(t.timestamp)), h("td", {}, t.txn_id),
      h("td", {}, shortAcc(t.sender) + " → " + shortAcc(t.receiver)),
      h("td", { class: "num" }, fmtMoney(t.amount)),
      h("td", {}, meter(t.score)),
      h("td", {}, h("span", { class: "badge " + t.action }, ACTION_LABEL[t.action])),
      h("td", { class: "why" }, t.reasons[0] || ""))));
}

const DECISION_TEXT = {
  approve: "No risk pattern found, so the payment goes through.",
  warn: "Looks unusual. The payment is held for a 15-minute cooling-off period and the customer sees a warning.",
  block: "Looks like part of a mule network. The payment is declined (simulated) and the connected accounts are flagged for review.",
};
async function selectTxn(id) {
  state.txnId = id; state.caseId = null; state.highlight = new Set();
  const t = await api("/transactions/" + id);
  const ks = kindsOf(t.reasons);
  $("detail-title").textContent = "3. Why this score";
  $("detail").replaceChildren(
    h("div", {}, h("span", { class: "badge " + t.action }, ACTION_LABEL[t.action])),
    h("div", { class: "title" }, fmtMoney(t.amount) + ": " + shortAcc(t.sender) + " → " + shortAcc(t.receiver)),
    meter(t.score),
    h("div", { class: "plain" }, h("b", {}, "Decision: "), DECISION_TEXT[t.action]),
    ks.length ? h("p", { class: "hint", style: "margin-top:8px" }, ks[0].plain) : null,
    h("h3", {}, "What MuleShield noticed"),
    t.reasons.length ? h("ul", {}, t.reasons.map(r => h("li", {}, r))) : h("p", { class: "muted" }, "Nothing unusual about this payment or the accounts around it."),
    h("h3", {}, "Payment details"),
    h("dl", { class: "kv" },
      h("dt", {}, "Time"), h("dd", {}, t.timestamp.replace("T", " ")), h("dt", {}, "Device"), h("dd", {}, t.device_id), h("dt", {}, "City"), h("dd", {}, t.geo),
      t.cooling_off_until ? [h("dt", {}, "Held until"), h("dd", {}, t.cooling_off_until.replace("T", " "))] : null),
    h("h3", {}, "Signals measured"),
    h("dl", { class: "kv" }, Object.entries(t.features).filter(([k]) => SIGNAL[k]).flatMap(([k, v]) => [h("dt", {}, SIGNAL[k][0]), h("dd", {}, String(SIGNAL[k][1](v)))])),
    t.alert_id ? h("div", { class: "actions" }, h("button", { class: "btn small", onclick: () => selectCase(t.alert_id) }, "Open the case this belongs to")) : null);
  await drawGraph(t.sender, 1);
  refresh();
}

// ------------------------------------------------------------------ graph
const HOLD_COLOUR = { normal: "#5aa9ff", watch: "#ffd166", flagged_for_review: "#ff9f43", lien_simulated: "#ff4d6d" };
let animOn = !matchMedia("(prefers-reduced-motion: reduce)").matches;
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function buildStyle() {
  // The graph panel is always a dark "radar" screen with neon colours, in both light and dark page themes.
  return [
    { selector: "node", style: { label: "data(label)", "font-size": 10, color: "#d8e6f5", "text-valign": "bottom", "text-margin-y": 5,
        "text-outline-color": "#0b1626", "text-outline-width": 2, "background-color": "data(colour)", width: "data(size)", height: "data(size)",
        "border-width": 2, "border-color": "#0b1626", "underlay-color": "data(colour)", "underlay-opacity": 0.16, "underlay-padding": 6, "underlay-shape": "ellipse", "min-zoomed-font-size": 7 } },
    { selector: 'node[kind = "device"]', style: { shape: "diamond", width: 20, height: 20, "background-color": "#b28cff", "underlay-color": "#b28cff" } },
    { selector: 'node[kind = "ip"]', style: { shape: "hexagon", width: 18, height: 18, "background-color": "#3fd0c9", "underlay-color": "#3fd0c9" } },
    { selector: "node.hl", style: { "border-width": 3, "border-color": "#ffffff" } },
    { selector: "node:selected", style: { "border-width": 4, "border-color": "#3fd0c9" } },
    { selector: "edge", style: { width: "data(w)", "line-color": "#4fb3c8", "target-arrow-color": "#4fb3c8", "target-arrow-shape": "triangle", opacity: 0.6,
        "curve-style": "bezier", label: "data(label)", "font-size": 8, color: "#9fb6cc", "min-zoomed-font-size": 9,
        "text-background-color": "#0b1626", "text-background-opacity": 0.8, "text-background-padding": 1 } },
    { selector: 'edge[rel != "TRANSACTED"]', style: { "line-style": "dotted", "line-color": "#7a6bb0", opacity: 0.4, "target-arrow-shape": "none", label: "" } },
    { selector: "edge.hot", style: { "line-color": "#ff5d7a", "target-arrow-color": "#ff5d7a", opacity: 0.95, "line-style": "dashed", "line-dash-pattern": [9, 6], color: "#ffb3c0" } },
    { selector: ".faded", style: { opacity: 0.1 } },
  ];
}

// Moving dashes on suspicious payments and a pulsing glow on flagged accounts.
let lastTick = 0;
function animLoop(ts) {
  requestAnimationFrame(animLoop);
  if (!cy || !animOn || document.hidden || ts - lastTick < 40) return;
  lastTick = ts;
  const t = ts / 1000, p = (Math.sin(t * 3) + 1) / 2;
  cy.batch(() => {
    cy.edges(".hot").style("line-dash-offset", -t * 22);
    cy.nodes(".risky").style({ "underlay-opacity": 0.2 + 0.35 * p, "underlay-padding": 6 + 10 * p });
  });
}
requestAnimationFrame(animLoop);

function ensureCy() {
  if (cy) return cy;
  cy = cytoscape({ container: $("cy"), wheelSensitivity: 0.25, minZoom: 0.2, maxZoom: 3, style: buildStyle() });
  cy.on("tap", "node", ev => { const d = ev.target.data(); if (d.kind === "account") showAccount(d.id); });
  cy.on("mouseover", "node", ev => {
    const d = ev.target.data();
    cy.elements().addClass("faded"); ev.target.closedNeighborhood().removeClass("faded");
    $("graph-hint").textContent = d.kind === "account"
      ? `${d.id}: ${HOLD_LABEL[d.hold] || "normal"}, highest risk score ${d.max_score}. Click to see its payments.`
      : `${d.kind === "device" ? "Device" : "IP address"} ${d.label}: every account joined to it is used from the same place.`;
  });
  cy.on("mouseout", "node", () => { cy.elements().removeClass("faded"); $("graph-hint").textContent = "Hover a circle to see who it is. Click an account to see its payments."; });
  return cy;
}

async function drawGraph(account, hops = 2) {
  $("search-input").value = account;
  let g;
  try { g = await api("/graph?account=" + encodeURIComponent(account) + "&hops=" + hops); }
  catch (e) { if (e.status === 404) { showBanner(`Account "${account}" has not appeared in any payment yet.`); setTimeout(hideBanner, 3500); return; } throw e; }
  $("graph-title").textContent = `2. Network around ${shortAcc(account)}` + (g.truncated ? " (trimmed)" : "");
  const deg = {};
  g.edges.forEach(e => { if (e.rel === "TRANSACTED") { deg[e.source] = (deg[e.source] || 0) + 1; deg[e.target] = (deg[e.target] || 0) + 1; } });
  const els = [];
  g.nodes.forEach(n => els.push({ group: "nodes", data: {
    id: n.id, kind: n.kind, hold: n.hold, max_score: n.max_score, label: n.kind === "account" ? shortAcc(n.id) : n.id.replace(/^dev:|^ip:/, ""),
    colour: HOLD_COLOUR[n.hold] || "#7d96b3", size: 18 + Math.min(20, (deg[n.id] || 0) * 2) },
    classes: (state.highlight.has(n.id) ? "hl " : "") + (n.hold === "flagged_for_review" || n.hold === "lien_simulated" ? "risky" : "") }));
  const risky = new Set(g.nodes.filter(n => n.hold === "flagged_for_review" || n.hold === "lien_simulated").map(n => n.id));
  g.edges.forEach((e, i) => els.push({ group: "edges", data: {
    id: "e" + i, source: e.source, target: e.target, rel: e.rel,
    w: e.rel === "TRANSACTED" ? Math.min(6, 1 + Math.log2(e.count + 1)) : 1,
    label: e.rel === "TRANSACTED" ? fmtMoney(e.amount) + (e.count > 1 ? " ×" + e.count : "") : "" },
    classes: e.rel === "TRANSACTED" && (risky.has(e.source) || risky.has(e.target)) ? "hot" : "" }));
  const c = ensureCy();
  c.style(buildStyle());
  c.elements().remove();
  c.add(els);
  c.layout({ name: "cose", animate: animOn, animationDuration: 1100, randomize: animOn, fit: true, nodeRepulsion: () => 9000, idealEdgeLength: () => 70, padding: 25 }).run();
  if (!animOn) c.fit(undefined, 25);
}

async function showAccount(id) {
  state.txnId = null; state.caseId = null;
  const [txns, held] = await Promise.all([api("/transactions?account=" + encodeURIComponent(id) + "&limit=8"), api("/accounts")]);
  const status = (held.find(a => a.account === id) || {}).status || "normal";
  $("detail-title").textContent = "3. Account " + shortAcc(id);
  $("detail").replaceChildren(
    h("div", {}, h("span", { class: "badge status" }, "status: " + HOLD_LABEL[status])),
    h("h3", {}, "Latest payments"),
    txns.length ? h("ul", {}, txns.map(t => h("li", {}, `${fmtTime(t.timestamp)}: ${t.sender === id ? "sent " + fmtMoney(t.amount) + " to " + shortAcc(t.receiver) : "received " + fmtMoney(t.amount) + " from " + shortAcc(t.sender)} (risk ${t.score})`)))
      : h("p", { class: "muted" }, "No flagged payments for this account. Set the filter below to All payments to see its ordinary ones."),
    h("div", { class: "actions" }, h("button", { class: "btn small", onclick: () => drawGraph(id, 1) }, "Centre graph on this account")));
}

// --------------------------------------------------------------- refresh
async function refresh() {
  const f = $("filter").value;
  const query = f === "flagged" ? "&min_score=41" : f ? "&action=" + f : "";
  try {
    const [s, cases, txns] = await Promise.all([api("/stats"), api("/alerts"), api("/transactions?limit=80" + query)]);
    document.body.classList.toggle("loaded", s.transactions > 0);
    renderVerdict(s); renderStats(s); renderCases(cases); renderTable(txns);
    return { stats: s, cases };
  } catch (e) { return null; /* banner already shown */ }
}

async function loadDemo() {
  const b = $("btn-demo"); b.disabled = true; b.textContent = "Checking 5,000+ payments...";
  let first;
  try { await api("/replay", { body: {} }); const r = await refresh(); first = r && r.cases[0]; }
  finally { b.disabled = false; b.textContent = "Load demo data"; }
  if (first) selectCase(first.id);
}

$("btn-demo").onclick = loadDemo;
$("btn-refresh").onclick = () => refresh();
$("btn-reset").onclick = async () => {
  await api("/reset", { body: {} });
  state.caseId = state.txnId = null; state.highlight = new Set();
  if (cy) cy.elements().remove();
  $("graph-title").textContent = "2. Network of accounts";
  $("detail-title").textContent = "3. Why it was flagged";
  $("detail").replaceChildren(h("p", { class: "muted" }, "Select a case, a payment or an account."));
  refresh();
};
$("filter").onchange = () => refresh();
const animBtn = $("btn-anim");
if (animBtn) { const sync = () => { animBtn.textContent = "Animation: " + (animOn ? "on" : "off"); animBtn.setAttribute("aria-pressed", animOn); };
  animBtn.onclick = () => { animOn = !animOn; sync(); if (cy && !animOn) { cy.edges(".hot").style("line-dash-offset", 0); cy.nodes(".risky").style({ "underlay-opacity": 0.3, "underlay-padding": 8 }); } };
  sync(); }
$("search").onsubmit = e => { e.preventDefault(); const v = $("search-input").value.trim(); if (v) { state.highlight = new Set(); drawGraph(v, 1); } };
window.addEventListener("resize", () => { if (cy) { cy.resize(); cy.fit(undefined, 25); } });

(async () => {                                   // if the server already holds data, show it straight away
  const r = await refresh();
  if (r && r.cases.length) selectCase(r.cases[0].id);
})();
