import {
  collection, doc, getDoc, onSnapshot, runTransaction, serverTimestamp,
  updateDoc, addDoc, query, where, orderBy, limit
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import {
  onAuthStateChanged, signInWithEmailAndPassword, signOut
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js";
import { auth, db, functions } from "./firebase.js";

const BUSINESSES = [
  { id: "kasieyatama", name: "Kasieyatama" },
  { id: "kims_palor", name: "Kim's Palor" },
  { id: "shaw_trading", name: "Shaw Trading" },
  { id: "mobile_phone", name: "Mobile Phone" },
  { id: "softdrinks", name: "Softdrinks" }
];
const MODULES = {
  po: { title: "PO Records", collection: "po_records", singular: "PO record" },
  advice: { title: "Advice Records", collection: "advice_records", singular: "advice record" },
  delivery: { title: "Delivery Records", collection: "delivery_records", singular: "delivery record" }
};
const state = {
  user: null, profile: null, activeView: "dashboard", businessId: BUSINESSES[0].id,
  records: {}, poChoices: {}, unsubs: [],
  logs: [], users: [], filters: {}, loading: true, authMessage: ""
};
const $ = selector => document.querySelector(selector);
const main = $("#main-content");
const businessName = id => BUSINESSES.find(item => item.id === id)?.name || id;
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const migrantNamesHtml = value => String(value ?? "").split(/\r?\n/)
  .map(name => name.trim()).filter(Boolean).map(escapeHtml).join("<br>") || "—";
const dateText = value => value ? String(value).slice(0, 10) : "—";
const asDate = value => value?.toDate ? value.toDate() : value ? new Date(value) : null;
const formatDate = value => {
  const date = asDate(value);
  return date && !Number.isNaN(date.valueOf()) ? date.toLocaleDateString() : "—";
};
const money = value => new Intl.NumberFormat("en-SL", {
  style: "currency", currency: "SLE", maximumFractionDigits: 2
}).format(Number(value) || 0);
const keyForNumber = value => String(value || "").trim().toUpperCase();
const recordPath = (businessId, moduleKey) =>
  collection(db, "businesses", businessId, MODULES[moduleKey].collection);
const recordsFor = (businessId, moduleKey) =>
  state.records[`${businessId}:${moduleKey}`] || [];
const poChoicesFor = businessId => state.profile?.role === "ADMIN"
  ? recordsFor(businessId, "po")
  : state.poChoices[businessId] || [];
const toast = (message, type = "success") => {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  $("#toast-region").append(node);
  window.setTimeout(() => node.remove(), 4200);
};
const showError = error => {
  console.error(error);
  toast(error?.message || "Something went wrong. Please try again.", "error");
};
const setBusy = (button, busy, label = "Saving…") => {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = label;
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText || button.textContent;
  }
};

function allowedBusinesses() {
  if (state.profile?.role === "ADMIN") return BUSINESSES;
  const assignment = state.profile?.businesses;
  const ids = Array.isArray(assignment)
    ? assignment
    : typeof assignment === "string"
      ? assignment.split(/[,[\]"\s]+/).filter(Boolean)
      : [];
  return BUSINESSES.filter(business => ids.includes(business.id));
}

function renderNavigation() {
  const allowed = allowedBusinesses();
  const sections = allowed.map(business => `
    <div class="nav-group">
      <button class="nav-link business-link ${state.activeView.startsWith(`${business.id}:`) ? "active" : ""}"
        data-view="${business.id}:po"><span class="nav-icon">▦</span>${escapeHtml(business.name)}</button>
      ${Object.keys(MODULES).map(key => {
        const view = `${business.id}:${key}`;
        return `<button class="nav-link sub-link ${state.activeView === view ? "active" : ""}" data-view="${view}">
          <span class="nav-dot"></span>${MODULES[key].title}</button>`;
      }).join("")}
    </div>`).join("");
  $("#navigation").innerHTML = `
    <button class="nav-link ${state.activeView === "dashboard" ? "active" : ""}" data-view="dashboard"><span class="nav-icon">⌂</span>Dashboard</button>
    <p class="nav-caption">BUSINESSES</p>${sections}
    <p class="nav-caption">WORKSPACE</p>
    <button class="nav-link ${state.activeView === "reports" ? "active" : ""}" data-view="reports"><span class="nav-icon">▤</span>Reports</button>
    ${state.profile?.role === "ADMIN" ? `
      <button class="nav-link ${state.activeView === "users" ? "active" : ""}" data-view="users"><span class="nav-icon">♙</span>User Management</button>
      <button class="nav-link ${state.activeView === "logs" ? "active" : ""}" data-view="logs"><span class="nav-icon">◷</span>Activity Logs</button>` : ""}
    <button class="nav-link ${state.activeView === "settings" ? "active" : ""}" data-view="settings"><span class="nav-icon">⚙</span>Settings</button>`;
  $("#navigation").querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => {
    state.activeView = button.dataset.view;
    if (state.activeView.includes(":")) state.businessId = state.activeView.split(":")[0];
    renderNavigation();
    renderPage();
    closeSidebar();
  }));
  const name = state.profile?.displayName || state.user?.email || "Staff member";
  $("#user-summary").innerHTML = `<span class="avatar">${escapeHtml(name.slice(0, 1).toUpperCase())}</span>
    <span><strong>${escapeHtml(name)}</strong><small>${escapeHtml(state.profile?.role || "STAFF")}</small></span>`;
  $("#topbar-user").textContent = name;
}

function startListeners() {
  state.unsubs.forEach(unsub => unsub());
  state.unsubs = [];
  state.records = {};
  state.poChoices = {};
  state.loading = false;
  const profileRef = doc(db, "users", state.user.uid);
  state.unsubs.push(onSnapshot(profileRef, snapshot => {
    if (!snapshot.exists() || snapshot.data().active !== true) {
      state.records = {};
      state.profile = null;
      state.authMessage = "Your account is no longer active. Contact your administrator.";
      state.unsubs.forEach(unsub => unsub());
      signOut(auth).catch(showError);
      return;
    }
    const updatedProfile = { uid: state.user.uid, ...snapshot.data() };
    const oldAccess = `${state.profile.role}:${(state.profile.businesses || []).slice().sort().join(",")}`;
    const newAccess = `${updatedProfile.role}:${(updatedProfile.businesses || []).slice().sort().join(",")}`;
    const displayNameChanged = state.profile.displayName !== updatedProfile.displayName;
    state.profile = updatedProfile;
    if (oldAccess !== newAccess) {
      state.loading = true;
      renderNavigation();
      startListeners();
    } else if (displayNameChanged) {
      renderNavigation();
      renderPage();
    }
  }, error => {
    if (error.code === "permission-denied") {
      state.records = {};
      state.profile = null;
      state.authMessage = "Your account access has changed. Contact your administrator.";
      signOut(auth).catch(showError);
    } else showError(error);
  }));
  const subscribeToRecords = (business, key) => {
    const recordsRef = recordPath(business.id, key);
    const source = state.profile.role === "ADMIN" || key === "po"
      ? recordsRef
      : query(recordsRef, where("createdBy", "==", state.user.uid));
    state.unsubs.push(onSnapshot(source, snapshot => {
      const loadedRecords = snapshot.docs
        .map(item => ({ id: item.id, ...item.data() }))
        .filter(item => !item.archived);
      if (key === "po" && state.profile.role !== "ADMIN") {
        state.poChoices[business.id] = loadedRecords;
        state.records[`${business.id}:${key}`] = loadedRecords
          .filter(item => item.createdBy === state.user.uid);
      } else {
        state.records[`${business.id}:${key}`] = loadedRecords;
      }
      state.loading = false;
      if (key === "po") {
        refreshFamilyCaseOptions();
        refreshAdvicePoOptions(business.id);
      }
      $("#connection-indicator").classList.remove("offline");
      $("#connection-indicator").innerHTML = "<i></i> Live data";
      renderPage();
    }, error => {
      $("#connection-indicator").classList.add("offline");
      $("#connection-indicator").innerHTML = "<i></i> Connection issue";
      showError(error);
    }));
  };
  for (const business of allowedBusinesses()) {
    for (const key of Object.keys(MODULES)) subscribeToRecords(business, key);
  }
  if (state.profile?.role === "ADMIN") subscribeToLogs();
}

function subscribeToLogs() {
  const q = query(collection(db, "activity_logs"), orderBy("createdAt", "desc"), limit(100));
  state.unsubs.push(onSnapshot(q, snapshot => {
    state.logs = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    if (state.activeView === "logs" || state.activeView === "dashboard") renderPage();
  }, showError));
}

function getAll(moduleKey) {
  return allowedBusinesses().flatMap(business => recordsFor(business.id, moduleKey)
    .map(record => ({ ...record, businessId: business.id })));
}

function familyCasesForChild() {
  const accessible = getAll("po")
    .filter(record => record.familyCase === "Yes" && !record.archived)
    .map(record => ({ ...record, businessId: record.businessId }));
  return accessible.sort((a, b) =>
    `${businessName(a.businessId)} ${a.poNumber}`.localeCompare(`${businessName(b.businessId)} ${b.poNumber}`));
}

function familyCaseValue(record) {
  return `${record.businessId}|${record.poNumber}`;
}

function familyCaseOptions(selected = "") {
  const records = familyCasesForChild();
  const options = records.map(record => {
    const value = `${record.businessId}|${record.id}|${record.poNumber}`;
    return `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(businessName(record.businessId))} · ${escapeHtml(record.poNumber)} · ${escapeHtml(record.migrantName)}</option>`;
  }).join("");
  const stillLoading = allowedBusinesses().some(business => !Object.hasOwn(state.records, `${business.id}:po`));
  const placeholder = stillLoading ? "Loading Family Cases…" : "No Family Case";
  return `<option value="">${placeholder}</option>${options}`;
}

function refreshFamilyCaseOptions() {
  const select = $("#family-case-selection");
  if (!select) return;
  const selected = select.value;
  select.innerHTML = familyCaseOptions(selected);
  if ([...select.options].some(option => option.value === selected)) select.value = selected;
}

function renderPage() {
  if (!state.user || !state.profile) return;
  const [businessId, moduleKey] = state.activeView.split(":");
  const labels = {
    dashboard: "Dashboard", reports: "Reports", users: "User Management",
    logs: "Activity Logs", settings: "Settings"
  };
  $("#page-context").textContent = businessId ? `${businessName(businessId)} · ${MODULES[moduleKey]?.title || ""}` : labels[state.activeView] || "Dashboard";
  if (state.loading) {
    main.innerHTML = `<div class="loading-panel"><span class="spinner"></span><p>Loading records…</p></div>`;
    return;
  }
  if (state.activeView === "dashboard") return renderDashboard();
  if (state.activeView === "reports") return renderReports();
  if (state.activeView === "users") return renderUsers();
  if (state.activeView === "logs") return renderLogs();
  if (state.activeView === "settings") return renderSettings();
  if (!allowedBusinesses().some(item => item.id === businessId) || !MODULES[moduleKey]) {
    main.innerHTML = `<section class="empty-state"><h2>Business unavailable</h2><p>Your account is not authorised for this business.</p></section>`;
    return;
  }
  renderRecords(businessId, moduleKey);
}

function renderDashboard() {
  const po = getAll("po"), advice = getAll("advice"), deliveries = getAll("delivery");
  const supplied = po.filter(item => item.supplied === "Yes").length;
  const paid = advice.filter(item => item.paid === "Yes").length;
  const cards = [
    ["PO records", po.length, "Records you can access", "▦"],
    ["Advice records", advice.length, "Advice entries received", "▤"],
    ["Delivery records", deliveries.length, "Deliveries recorded", "⇧"],
    ["Supplied POs", supplied, `${po.length - supplied} outstanding`, "✓"],
    ["Outstanding POs", po.length - supplied, "Awaiting supply", "◷"],
    ["Paid advice", paid, `${advice.length - paid} unpaid`, "$"],
    ["Unpaid advice", advice.length - paid, "Awaiting payment", "◷"]
  ];
  const monthStart = new Date();
  monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const monthly = [
    ["PO", po.filter(item => asDate(item.dateReceived) >= monthStart).length],
    ["Advice", advice.filter(item => asDate(item.adviceDate) >= monthStart).length],
    ["Delivery", deliveries.filter(item => asDate(item.deliveryDate) >= monthStart).length]
  ];
  const businessRows = allowedBusinesses().map(business => {
    const bpo = recordsFor(business.id, "po"), badvice = recordsFor(business.id, "advice"), bd = recordsFor(business.id, "delivery");
    return `<tr><td><strong>${escapeHtml(business.name)}</strong></td><td>${bpo.length}</td><td>${bpo.filter(r => r.supplied === "Yes").length}</td><td>${badvice.length}</td><td>${bd.length}</td></tr>`;
  }).join("");
  const recentRecords = [...po.map(item => ({ ...item, type: "PO", date: item.updatedAt || item.createdAt })),
    ...advice.map(item => ({ ...item, type: "Advice", date: item.updatedAt || item.createdAt })),
    ...deliveries.map(item => ({ ...item, type: "Delivery", date: item.updatedAt || item.createdAt }))]
    .sort((a, b) => (asDate(b.date)?.valueOf() || 0) - (asDate(a.date)?.valueOf() || 0)).slice(0, 6);
  const recentIsAudit = state.profile.role === "ADMIN";
  const recent = recentIsAudit
    ? state.logs.slice(0, 6).map(log => ({
      type: log.action, businessId: log.businessId,
      poNumber: log.recordId || log.details || log.actorEmail, date: log.createdAt,
      migrantName: log.actorEmail || log.actorUid || ""
    }))
    : recentRecords;
  main.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">OVERVIEW</p><h1>Dashboard</h1><p class="muted">${state.profile.role === "ADMIN" ? "All records across all businesses." : "Only records you created in your assigned businesses."}</p></div>
      ${allowedBusinesses().length ? `<button class="button primary" data-action="quick-add">＋ Add record</button>` : ""}</div>
    <section class="stats-grid">${cards.map(([label, number, note, icon]) => `<article class="stat-card"><div class="stat-top"><span>${label}</span><b>${icon}</b></div><strong>${number}</strong><small>${note}</small></article>`).join("")}</section>
    <div class="dashboard-grid">
      <section class="panel"><div class="panel-heading"><div><h2>Business overview</h2><p>Records by your assigned businesses</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Business</th><th>POs</th><th>Supplied</th><th>Advice</th><th>Deliveries</th></tr></thead><tbody>${businessRows || emptyRow(5)}</tbody></table></div></section>
      <section class="panel"><div class="panel-heading"><div><h2>This month</h2><p>New records received</p></div></div>
        <div class="monthly-bars">${monthly.map(([label, count]) => `<div class="bar-row"><span>${label}</span><div class="bar-track"><i style="width:${count ? Math.max(8, Math.min(100, count * 10)) : 0}%"></i></div><strong>${count}</strong></div>`).join("")}</div>
        <p class="hint">Counts reflect records dated from the first day of this month.</p></section>
      <section class="panel wide"><div class="panel-heading"><div><h2>Recent activity</h2><p>${state.profile.role === "ADMIN" ? "Latest audit events" : "Latest record updates"}</p></div><button class="text-button" data-view="reports">View reports →</button></div>
        <div class="table-wrap"><table><thead><tr><th>${recentIsAudit ? "Activity" : "Record"}</th><th>${recentIsAudit ? "Action" : "Type"}</th><th>Business</th><th>${recentIsAudit ? "Date & time" : "Date received"}</th><th>${recentIsAudit ? "By" : "Status"}</th></tr></thead>
        <tbody>${recent.map(item => `<tr><td><strong>${escapeHtml(item.adviceNumber || item.poNumber || item.migrantName || "Advice record")}</strong><small>${recentIsAudit ? escapeHtml(item.migrantName || "") : migrantNamesHtml(item.migrantName || item.caseworkerName || "")}</small></td>
          <td>${escapeHtml(item.type)}</td><td>${escapeHtml(item.businessId ? businessName(item.businessId) : "—")}</td><td>${recentIsAudit ? formatDateTime(item.date) : formatDate(item.dateReceived || item.adviceDate || item.deliveryDate)}</td>
          <td>${recentIsAudit ? escapeHtml(item.migrantName) : statusBadge(item.type === "PO" ? item.supplied : item.type === "Advice" ? item.paid === "Yes" ? "Paid" : "Unpaid" : "Recorded")}</td></tr>`).join("") || emptyRow(5, "No recent activity.")}</tbody></table></div></section>
    </div>`;
  main.querySelector('[data-action="quick-add"]')?.addEventListener("click", showQuickAdd);
  main.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => {
    state.activeView = button.dataset.view; renderNavigation(); renderPage();
  }));
}

function renderRecords(businessId, moduleKey) {
  const module = MODULES[moduleKey];
  const all = recordsFor(businessId, moduleKey);
  const canManageBusiness = allowedBusinesses().some(item => item.id === businessId);
  const search = (state.filters.search || "").toLowerCase();
  const filtered = all.filter(record => {
    const haystack = Object.values(record).join(" ").toLowerCase();
    if (search && !haystack.includes(search)) return false;
    const from = state.filters.from ? new Date(`${state.filters.from}T00:00:00`) : null;
    const to = state.filters.to ? new Date(`${state.filters.to}T23:59:59`) : null;
    const recordDate = asDate(record.dateReceived || record.adviceDate || record.deliveryDate);
    if (from && (!recordDate || recordDate < from)) return false;
    if (to && (!recordDate || recordDate > to)) return false;
    if (state.filters.category && record.category !== state.filters.category) return false;
    if (state.filters.status && (moduleKey === "po" ? record.supplied : moduleKey === "advice" ? record.paid : "") !== state.filters.status) return false;
    return true;
  }).sort((a, b) => (asDate(b.dateReceived || b.adviceDate || b.deliveryDate)?.valueOf() || 0) -
    (asDate(a.dateReceived || a.adviceDate || a.deliveryDate)?.valueOf() || 0));
  const columns = moduleKey === "po"
    ? [["PO Number", r => r.poNumber], ["Migrant Code", r => escapeHtml(r.migrantCode || "—")], ["Invoice Number", r => escapeHtml(r.invoiceNumber || "—")], ["Migrant", r => r.migrantName], ["Caseworker", r => r.caseworkerName], ["Date Received", r => formatDate(r.dateReceived)], ["Category", r => r.category], ["Age Group", r => r.ageGroup], ["Family Case?", r => r.familyCase], ["Family Case Link", r => r.familyCasePoNumber ? `${escapeHtml(businessName(r.familyCaseBusinessId))} · ${escapeHtml(r.familyCasePoNumber)}` : "—"], ["Supplied", r => statusBadge(r.supplied)]]
    : moduleKey === "advice"
      ? [["Migrant Names", r => migrantNamesHtml(r.migrantName)], ["PO Number", r => r.poNumber], ["Advice Date", r => formatDate(r.adviceDate)], ["Date Received", r => formatDate(r.dateReceived)], ["Invoice Number", r => escapeHtml(r.invoiceNumber || "—")], ["Paid / Not Paid", r => statusBadge(r.paid === "Yes" ? "Paid" : "Not Paid")], ["Amount on PO", r => money(r.amount)], ["Advice Number", r => escapeHtml(r.adviceNumber || "—")]]
      : [["Delivery Number", r => escapeHtml(r.deliveryNumber || "—")], ["Delivery Date", r => formatDate(r.deliveryDate)], ["Migrant", r => r.migrantName], ["Invoice Number", r => escapeHtml(r.invoiceNumber || "—")], ["PO Number", r => r.poNumber]];
  const summary = moduleKey === "advice" ? `<div class="inline-summary"><span>Paid: <strong>${money(all.filter(r => r.paid === "Yes").reduce((sum, r) => sum + Number(r.amount || 0), 0))}</strong></span>
    <span>Unpaid: <strong>${money(all.filter(r => r.paid === "No").reduce((sum, r) => sum + Number(r.amount || 0), 0))}</strong></span></div>` : "";
  main.innerHTML = `
    <div class="page-heading"><div><p class="eyebrow">${escapeHtml(businessName(businessId).toUpperCase())}</p><h1>${module.title}</h1><p class="muted">Search, filter and manage ${module.singular}s for this business.</p></div>
      ${canManageBusiness ? `<button class="button primary" data-action="add">＋ Add ${module.singular}</button>` : ""}</div>
    ${summary}
    <section class="panel records-panel">
      <div class="toolbar"><label class="search-field"><span>⌕</span><input id="record-search" type="search" placeholder="Search records…" value="${escapeHtml(state.filters.search || "")}"></label>
        <label class="filter-field">From<input id="filter-from" type="date" value="${escapeHtml(state.filters.from || "")}"></label>
        <label class="filter-field">To<input id="filter-to" type="date" value="${escapeHtml(state.filters.to || "")}"></label>
        ${moduleKey === "po" ? `<label class="filter-field">Category<select id="filter-category"><option value="">All categories</option><option ${state.filters.category === "Boy" ? "selected" : ""}>Boy</option><option ${state.filters.category === "Girl" ? "selected" : ""}>Girl</option></select></label>` : ""}
        ${moduleKey !== "delivery" ? `<label class="filter-field">Status<select id="filter-status"><option value="">All statuses</option>${(moduleKey === "po" ? ["Yes", "No"] : ["Yes", "No"]).map((v, i) => `<option value="${v}" ${state.filters.status === v ? "selected" : ""}>${moduleKey === "po" ? (v === "Yes" ? "Supplied" : "Outstanding") : (v === "Yes" ? "Paid" : "Unpaid")}</option>`).join("")}</select></label>` : ""}
        <button id="clear-filters" class="button secondary compact">Clear</button></div>
      <div class="table-wrap"><table><thead><tr>${columns.map(([label]) => `<th>${label}</th>`).join("")}<th>Actions</th></tr></thead>
        <tbody>${filtered.map(record => `<tr>${columns.map(([, render]) => `<td>${render(record) ?? "—"}</td>`).join("")}
          <td><button class="row-action" data-edit="${escapeHtml(record.id)}" aria-label="Edit record">Edit</button>${moduleKey === "po" && canManageBusiness ? `<button class="row-action delete" data-delete-migrant="${escapeHtml(record.id)}" aria-label="Permanently delete migrant record">Delete</button>` : ""}${state.profile.role === "ADMIN" ? `<button class="row-action archive" data-archive="${escapeHtml(record.id)}" aria-label="Archive record">Archive</button>` : ""}</td></tr>`).join("") || emptyRow(columns.length + 1, all.length ? "No records match these filters." : "No records have been added yet.")}</tbody></table></div>
      <div class="table-footer"><span>${filtered.length} of ${all.length} records</span><span>${canManageBusiness ? `Records are scoped to ${escapeHtml(businessName(businessId))}.` : "You can edit these migrant records; other actions require business access."}</span></div>
    </section>`;
  $("#record-search").addEventListener("input", event => { state.filters.search = event.target.value; renderRecords(businessId, moduleKey); focusSearch(event.target.value); });
  $("#filter-from").addEventListener("change", event => { state.filters.from = event.target.value; renderRecords(businessId, moduleKey); });
  $("#filter-to").addEventListener("change", event => { state.filters.to = event.target.value; renderRecords(businessId, moduleKey); });
  $("#filter-category")?.addEventListener("change", event => { state.filters.category = event.target.value; renderRecords(businessId, moduleKey); });
  $("#filter-status")?.addEventListener("change", event => { state.filters.status = event.target.value; renderRecords(businessId, moduleKey); });
  $("#clear-filters").addEventListener("click", () => { state.filters = {}; renderRecords(businessId, moduleKey); });
  main.querySelector('[data-action="add"]')?.addEventListener("click", () => openRecordForm(businessId, moduleKey));
  main.querySelectorAll("[data-edit]").forEach(button => button.addEventListener("click", () => {
    const record = all.find(item => item.id === button.dataset.edit);
    if (record) openRecordForm(businessId, moduleKey, record);
  }));
  main.querySelectorAll("[data-archive]").forEach(button => button.addEventListener("click", () => archiveRecord(businessId, moduleKey, button.dataset.archive)));
  main.querySelectorAll("[data-delete-migrant]").forEach(button => button.addEventListener("click", () =>
    deleteMigrantRecord(businessId, button.dataset.deleteMigrant)));
}

function focusSearch(value) {
  const input = $("#record-search");
  if (input) { input.focus(); input.setSelectionRange(value.length, value.length); }
}

function emptyRow(columns, message = "No records to display.") {
  return `<tr><td class="empty-cell" colspan="${columns}">${message}</td></tr>`;
}

function statusBadge(value) {
  const positive = ["Yes", "Paid", "Supplied", "Recorded"].includes(value);
  return `<span class="badge ${positive ? "positive" : value === "No" || value === "Unpaid" || value === "Not Paid" ? "warning" : "neutral"}">${escapeHtml(value || "—")}</span>`;
}

function renderReports() {
  const po = getAll("po"), advice = getAll("advice"), delivery = getAll("delivery");
  const rows = [
    ...po.map(r => ({ business: r.businessId, type: "Purchase order", number: r.poNumber, migrantCode: r.migrantCode, invoice: r.invoiceNumber, name: r.migrantName, date: r.dateReceived, status: r.supplied === "Yes" ? "Supplied" : "Outstanding", amount: "" })),
    ...advice.map(r => ({ business: r.businessId, type: "Advice", number: r.poNumber, adviceNumber: r.adviceNumber, migrantCode: "", invoice: r.invoiceNumber, name: r.migrantName, date: r.adviceDate, status: r.paid === "Yes" ? "Paid" : "Unpaid", amount: money(r.amount) })),
    ...delivery.map(r => ({ business: r.businessId, type: "Delivery", number: r.deliveryNumber || r.poNumber, adviceNumber: "", migrantCode: "", invoice: r.invoiceNumber, name: r.migrantName, date: r.deliveryDate, status: "Recorded", amount: "" }))
  ];
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">REPORTING</p><h1>Reports & exports</h1><p class="muted">${state.profile.role === "ADMIN" ? "All records across all businesses." : "Only records you created in your assigned businesses."}</p></div>
    <div class="button-row"><button id="export-csv" class="button secondary">↓ Export Excel (CSV)</button><button id="print-report" class="button primary">Print / Save PDF</button></div></div>
    <section class="stats-grid report-stats">
      <article class="stat-card"><div class="stat-top"><span>Total advice amount</span><b>$</b></div><strong>${money(advice.reduce((s, r) => s + Number(r.amount || 0), 0))}</strong><small>All advice records</small></article>
      <article class="stat-card"><div class="stat-top"><span>Paid advice amount</span><b>✓</b></div><strong>${money(advice.filter(r => r.paid === "Yes").reduce((s, r) => s + Number(r.amount || 0), 0))}</strong><small>Marked paid</small></article>
      <article class="stat-card"><div class="stat-top"><span>Unpaid advice amount</span><b>◷</b></div><strong>${money(advice.filter(r => r.paid === "No").reduce((s, r) => s + Number(r.amount || 0), 0))}</strong><small>Awaiting payment</small></article>
    </section>
    <section class="panel"><div class="toolbar report-toolbar">
      <label class="filter-field">Business<select id="report-business"><option value="">All accessible businesses</option>${allowedBusinesses().map(b => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("")}</select></label>
      <label class="filter-field">From<input id="report-from" type="date"></label><label class="filter-field">To<input id="report-to" type="date"></label>
      <label class="filter-field">Record type<select id="report-type"><option value="">All record types</option><option>Purchase order</option><option>Advice</option><option>Delivery</option></select></label></div>
      <div class="table-wrap"><table id="report-table"><thead><tr><th>Business</th><th>Type</th><th>Number / PO</th><th>Advice Number</th><th>Migrant Code</th><th>Invoice Number</th><th>Migrant</th><th>Date</th><th>Status</th><th>Amount on PO</th></tr></thead>
      <tbody>${rows.map(r => `<tr data-business="${r.business}" data-type="${r.type}" data-date="${dateText(r.date)}"><td>${escapeHtml(businessName(r.business))}</td><td>${r.type}</td><td>${escapeHtml(r.number || "—")}</td><td>${escapeHtml(r.adviceNumber || "—")}</td><td>${escapeHtml(r.migrantCode || "—")}</td><td>${escapeHtml(r.invoice || "—")}</td><td>${migrantNamesHtml(r.name)}</td><td>${formatDate(r.date)}</td><td>${escapeHtml(r.status)}</td><td>${r.amount}</td></tr>`).join("") || emptyRow(10)}</tbody></table></div>
      <div class="table-footer"><span id="report-count">${rows.length} records</span><span>Export contains only currently visible rows.</span></div></section>`;
  ["report-business", "report-from", "report-to", "report-type"].forEach(id => $(`#${id}`).addEventListener("change", updateReportFilter));
  $("#export-csv").addEventListener("click", exportReport);
  $("#print-report").addEventListener("click", () => window.print());
}

function updateReportFilter() {
  const business = $("#report-business").value, type = $("#report-type").value;
  const from = $("#report-from").value, to = $("#report-to").value;
  let count = 0;
  $("#report-table tbody").querySelectorAll("tr[data-business]").forEach(row => {
    const date = row.dataset.date;
    const show = (!business || row.dataset.business === business) && (!type || row.dataset.type === type) &&
      (!from || (date && date >= from)) && (!to || (date && date <= to));
    row.hidden = !show;
    if (show) count++;
  });
  $("#report-count").textContent = `${count} records`;
}

function exportReport() {
  const rows = [...$("#report-table").querySelectorAll("thead tr, tbody tr:not([hidden])")];
  const csv = rows.map(row => [...row.cells].map(cell => {
    const value = cell.innerText.replace(/[\r\n]+/g, " ");
    const safeValue = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safeValue.replace(/"/g, '""')}"`;
  }).join(",")).join("\r\n");
  downloadFile(`iom-records-${new Date().toISOString().slice(0, 10)}.csv`, `\uFEFF${csv}`, "text/csv;charset=utf-8");
}

function downloadFile(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.click();
  URL.revokeObjectURL(url);
}

function renderLogs() {
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">ADMINISTRATION</p><h1>Activity logs</h1><p class="muted">Recent system events. Logs are read-only and written by trusted server functions.</p></div></div>
    <section class="panel"><div class="table-wrap"><table><thead><tr><th>Date & time</th><th>User</th><th>Action</th><th>Business</th><th>Record</th><th>Details</th></tr></thead><tbody>
      ${state.logs.map(log => `<tr><td>${formatDateTime(log.createdAt)}</td><td>${escapeHtml(log.actorEmail || log.actorUid || "System")}</td><td>${escapeHtml(log.action || "—")}</td><td>${escapeHtml(log.businessId ? businessName(log.businessId) : "—")}</td><td>${escapeHtml(log.recordId || "—")}</td><td>${escapeHtml(log.details || "—")}</td></tr>`).join("") || emptyRow(6, "No activity logged yet.")}</tbody></table></div>
      <div class="table-footer"><span>Showing latest ${state.logs.length} events</span><span>Ordinary staff cannot access or change audit logs.</span></div></section>`;
}

function formatDateTime(value) {
  const date = asDate(value);
  return date ? date.toLocaleString() : "—";
}

async function renderUsers() {
  if (state.profile?.role !== "ADMIN") return;
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">ADMINISTRATION</p><h1>User management</h1><p class="muted">Add staff sign-ins and assign business access.</p></div><button id="new-user" class="button primary">＋ Add staff</button></div>
    <section class="panel"><div class="loading-panel small"><span class="spinner"></span><p>Loading accounts…</p></div></section>`;
  $("#new-user").addEventListener("click", openUserForm);
  try {
    const snapshot = await import("https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js").then(({ getDocs }) => getDocs(collection(db, "users")));
    if (state.activeView !== "users") return;
    const users = snapshot.docs.map(item => ({ uid: item.id, ...item.data() }));
    main.querySelector(".panel").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Staff member</th><th>Role</th><th>Business access</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      ${users.map(user => `<tr><td><strong>${escapeHtml(user.displayName || user.email || user.uid)}</strong><small>${escapeHtml(user.email || "")}</small></td><td>${escapeHtml(user.role || "STAFF")}</td>
        <td>${user.role === "ADMIN" ? "All businesses" : (user.businesses || []).map(businessName).map(escapeHtml).join(", ") || "None"}</td><td>${statusBadge(user.active === false ? "Inactive" : "Active")}</td>
        <td>${user.uid !== state.user.uid ? `<button class="row-action" data-user-edit="${user.uid}">Edit access</button>${user.active === false ? "" : `<button class="row-action archive" data-deactivate="${user.uid}">Deactivate</button>`}` : "Current account"}</td></tr>`).join("") || emptyRow(5, "No staff accounts found.")}</tbody></table></div>`;
    state.users = users;
    main.querySelectorAll("[data-user-edit]").forEach(button => button.addEventListener("click", () => openUserForm(users.find(item => item.uid === button.dataset.userEdit))));
    main.querySelectorAll("[data-deactivate]").forEach(button => button.addEventListener("click", () => deactivateUser(button.dataset.deactivate)));
  } catch (error) { showError(error); }
}

function renderSettings() {
  main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">PREFERENCES</p><h1>Settings</h1><p class="muted">Account and security information.</p></div></div>
    <section class="panel settings-panel"><h2>Signed-in account</h2><dl><div><dt>Name</dt><dd>${escapeHtml(state.profile?.displayName || "Not set")}</dd></div>
      <div><dt>Email</dt><dd>${escapeHtml(state.user.email)}</dd></div><div><dt>Role</dt><dd>${escapeHtml(state.profile?.role)}</dd></div>
      <div><dt>Record access</dt><dd>${state.profile?.role === "ADMIN" ? "All records across all five businesses" : "Only records you created in your assigned businesses"}</dd></div>
      <div class="notice"><strong>Data handling</strong><p>This system stores sensitive migrant information. Use only on approved devices and networks. Contact your administrator if access is incorrect.</p></div>
      <button id="settings-logout" class="button secondary">Sign out</button></section>`;
  $("#settings-logout").addEventListener("click", logout);
}

function showQuickAdd() {
  const businesses = allowedBusinesses();
  showModal("Add a record", `<form id="quick-add-form" class="form-stack">
    <label>Business<select name="business" required>${businesses.map(b => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("")}</select></label>
    <label>Record type<select name="module" required><option value="po">PO record</option><option value="advice">Advice record</option><option value="delivery">Delivery record</option></select></label>
    <div class="modal-actions"><button type="button" class="button secondary" data-close>Cancel</button><button class="button primary">Continue</button></div></form>`);
  $("#quick-add-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    closeModal();
    openRecordForm(data.get("business"), data.get("module"));
  });
}

function openRecordForm(businessId, moduleKey, record = null) {
  const poRecords = (moduleKey === "advice" ? poChoicesFor(businessId) : recordsFor(businessId, "po"))
    .filter(item => !item.archived);
  const selectedPoId = poRecords.find(item =>
    record?.poRecordId === item.id || record?.poNumber === item.poNumber)?.id
    || (moduleKey === "advice" ? record?.poRecordId || record?.poNumber : "");
  const editing = Boolean(record);
  let fields = "";
  if (moduleKey === "po") fields = `
    ${inputField("poNumber", "PO Number", "text", record?.poNumber, true, false)}
    ${inputField("migrantCode", "Migrant Code", "text", record?.migrantCode, false)}
    ${inputField("invoiceNumber", "Invoice Number", "text", record?.invoiceNumber, false)}
    ${inputField("migrantName", "Migrant's Name", "text", record?.migrantName)}
    ${inputField("caseworkerName", "Caseworker Name", "text", record?.caseworkerName)}
    ${inputField("dateReceived", "Date Received", "date", record?.dateReceived)}
    <label id="category-field" class="${record?.ageGroup === "Child" ? "" : "hidden"}">Category<select id="category-select" name="category">${["Boy", "Girl"].map(option => `<option ${option === (record?.category || "Boy") ? "selected" : ""}>${option}</option>`).join("")}</select></label>
    ${selectField("ageGroup", "Age Group", ["Adult", "Child"], record?.ageGroup || "Adult")}
    <label id="family-case-field" class="${record?.ageGroup === "Child" ? "" : "hidden"}">Linked Family Case (Optional)<select id="family-case-selection" name="familyCaseSelection">${familyCaseOptions(record?.familyCaseBusinessId && (record?.familyCasePoRecordId || record?.familyCasePoNumber) ? `${record.familyCaseBusinessId}|${record.familyCasePoRecordId || record.familyCasePoNumber}|${record.familyCasePoNumber || ""}` : "")}</select></label>
    ${selectField("supplied", "Supplied", ["Yes", "No"], record?.supplied || "No")}
    ${selectField("familyCase", "Family Case?", ["Yes", "No"], record?.familyCase || "No")}`;
  else if (moduleKey === "advice") fields = `
    ${textareaField("migrantName", "Migrant Names", record?.migrantName)}
    <div class="wide-field po-picker">
      <label>Search PO by migrant name or PO number<input id="po-search" type="search" placeholder="Type a migrant name or PO number"></label>
      <label>PO Number<select name="poRecordId" required>${poOptionMarkup(poRecords, selectedPoId)}</select></label>
    </div>
    ${inputField("adviceDate", "Advice Date", "date", record?.adviceDate)}
    ${inputField("dateReceived", "Date Received", "date", record?.dateReceived)}
    ${inputField("invoiceNumber", "Invoice Number", "text", record?.invoiceNumber, false)}
    <label>Paid / Not Paid<select name="paid" required><option value="Yes" ${record?.paid === "Yes" ? "selected" : ""}>Paid</option><option value="No" ${record?.paid !== "Yes" ? "selected" : ""}>Not Paid</option></select></label>
    ${inputField("amount", "Amount on PO (SLE)", "number", record?.amount, true, false, "min='0' step='0.01'")}
    ${inputField("adviceNumber", "Advice Number", "text", record?.adviceNumber, true, false, "maxlength='80'")}`;
  else fields = `
    ${inputField("deliveryNumber", "Delivery Number", "text", record?.deliveryNumber || record?.id, true, editing, "maxlength='80'")}
    ${inputField("deliveryDate", "Delivery Date", "date", record?.deliveryDate)}
    ${inputField("migrantName", "Migrant's Name", "text", record?.migrantName)}
    ${inputField("invoiceNumber", "Invoice Number", "text", record?.invoiceNumber, false)}
    <label>PO Number<select name="poRecordId" required>${poOptionMarkup(poRecords, selectedPoId)}</select></label>`;
  showModal(`${editing ? "Edit" : "Add"} ${MODULES[moduleKey].singular}`, `<form id="record-form" class="form-stack">
    <p class="form-context">${escapeHtml(businessName(businessId))}${editing ? " · Changes are recorded in the audit log." : ""}</p>
    <div class="form-grid">${fields}</div>
    <div class="modal-actions"><button type="button" class="button secondary" data-close>Cancel</button><button class="button primary">${editing ? "Save changes" : "Save record"}</button></div></form>`);
  const form = $("#record-form");
  form.dataset.businessId = businessId;
  form.dataset.moduleKey = moduleKey;
  form.dataset.selectedPoId = selectedPoId;
  form.addEventListener("submit", event => saveRecord(event, businessId, moduleKey, record));
  if (moduleKey === "advice") {
    const poSearch = $("#po-search");
    form.querySelector("[name='poRecordId']").addEventListener("change", event => {
      form.dataset.selectedPoId = event.currentTarget.value;
    });
    poSearch.addEventListener("input", () => refreshAdvicePoOptions(businessId));
  } else if (moduleKey === "delivery") {
    const poSelect = form.querySelector("[name='poRecordId']");
    const invoiceNumber = form.querySelector("[name='invoiceNumber']");
    poSelect.addEventListener("change", () => {
      const selectedPo = poRecords.find(item => item.id === poSelect.value);
      invoiceNumber.value = selectedPo?.invoiceNumber || "";
    });
  }
  if (moduleKey === "po") {
    const ageGroup = $("#record-form [name='ageGroup']");
    const categoryField = $("#category-field");
    const categorySelect = $("#category-select");
    const familyCaseField = $("#family-case-field");
    const familyCaseSelect = $("#family-case-selection");
    const updateFamilyCaseField = () => {
      const isChild = ageGroup.value === "Child";
      categoryField.classList.toggle("hidden", !isChild);
      categorySelect.required = isChild;
      familyCaseField.classList.toggle("hidden", !isChild);
      familyCaseSelect.required = false;
    };
    ageGroup.addEventListener("change", updateFamilyCaseField);
    updateFamilyCaseField();
  }
}

function poOptionMarkup(poRecords, selectedPoId, search = "") {
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const matchingRecords = poRecords.filter(item =>
    !normalizedSearch
      || String(item.migrantName || "").toLocaleLowerCase().includes(normalizedSearch)
      || String(item.poNumber || "").toLocaleLowerCase().includes(normalizedSearch));
  return `<option value="">Select a PO case</option>${matchingRecords.map(item =>
    `<option value="${escapeHtml(item.id)}" ${selectedPoId === item.id ? "selected" : ""}>${escapeHtml(item.poNumber)} · ${escapeHtml(item.migrantName)}</option>`).join("")}`;
}

function refreshAdvicePoOptions(businessId) {
  const form = $("#record-form");
  if (form?.dataset.moduleKey !== "advice" || form.dataset.businessId !== businessId) return;
  const poSearch = form.querySelector("#po-search");
  const poSelect = form.querySelector("[name='poRecordId']");
  const selectedPoId = form.dataset.selectedPoId || poSelect.value;
  const poRecords = poChoicesFor(businessId).filter(item => !item.archived);
  poSelect.innerHTML = poOptionMarkup(poRecords, selectedPoId, poSearch.value);
  if (Array.from(poSelect.options).some(option => option.value === selectedPoId)) {
    poSelect.value = selectedPoId;
  } else {
    poSelect.value = "";
    form.dataset.selectedPoId = "";
  }
}

function inputField(name, label, type, value = "", required = true, disabled = false, extra = "") {
  return `<label>${label}<input name="${name}" type="${type}" value="${escapeHtml(type === "date" ? dateText(value) : value)}" ${required ? "required" : ""} ${disabled ? "readonly" : ""} ${extra}></label>`;
}

function textareaField(name, label, value = "") {
  return `<label class="wide-field">${label}<textarea name="${name}" rows="3" required placeholder="Enter one migrant name per line.">${escapeHtml(value)}</textarea><small>Enter one migrant name per line.</small></label>`;
}

function selectField(name, label, options, value) {
  return `<label>${label}<select name="${name}" required>${options.map(option => `<option ${option === value ? "selected" : ""}>${option}</option>`).join("")}</select></label>`;
}

function showModal(title, content) {
  $("#modal-root").innerHTML = `<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-header"><h2 id="modal-title">${escapeHtml(title)}</h2><button class="icon-button" data-close aria-label="Close">×</button></div>${content}</section></div>`;
  $("#modal-root").querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", closeModal));
  $("#modal-root .modal-backdrop").addEventListener("click", event => { if (event.target.classList.contains("modal-backdrop")) closeModal(); });
  $("#modal-root input:not([disabled]), #modal-root select, #modal-root textarea")?.focus();
}

function closeModal() { $("#modal-root").innerHTML = ""; }

function validateRecord(data, moduleKey) {
  if (moduleKey === "advice") {
    data.migrantName = String(data.migrantName || "").split(/\r?\n/)
      .map(name => name.trim()).filter(Boolean).join("\n");
    if (!data.migrantName) throw new Error("Enter at least one migrant name.");
    data.adviceNumber = String(data.adviceNumber || "").trim();
    if (!data.adviceNumber) throw new Error("Advice Number is required.");
  }
  const required = moduleKey === "po" ? ["poNumber", "migrantName", "caseworkerName", "dateReceived", "supplied", "familyCase"] :
    moduleKey === "advice" ? ["adviceDate", "migrantName", "dateReceived", "amount", "adviceNumber", "poRecordId", "paid"] :
      ["deliveryNumber", "deliveryDate", "migrantName", "poRecordId"];
  for (const field of required) if (data[field] === "" || data[field] == null) throw new Error("Please complete all required fields.");
  if (moduleKey === "advice" && (!Number.isFinite(Number(data.amount)) || Number(data.amount) < 0)) throw new Error("Amount must be a valid non-negative number.");
  if (moduleKey === "delivery") {
    data.deliveryNumber = keyForNumber(data.deliveryNumber);
    if (!/^[A-Z0-9_-]{1,80}$/.test(data.deliveryNumber)) {
      throw new Error("Delivery Number may contain only letters, numbers, hyphens and underscores.");
    }
  }
  for (const field of ["invoiceNumber", "adviceNumber", "migrantCode"]) {
    if (data[field] != null) {
      data[field] = data[field].trim();
      if (data[field].length > 80) {
        const label = field === "invoiceNumber" ? "Invoice Number" : field === "adviceNumber" ? "Advice Number" : "Migrant Code";
        throw new Error(`${label} must be 80 characters or fewer.`);
      }
    }
  }
  if (moduleKey === "po") {
    data.poNumber = keyForNumber(data.poNumber);
    if (!/^[A-Z0-9_-]{1,80}$/.test(data.poNumber)) throw new Error("PO Number may contain only letters, numbers, hyphens and underscores.");
    if (!["Adult", "Child"].includes(data.ageGroup)) throw new Error("Select Adult or Child for the age group.");
    if (data.ageGroup === "Child" && !["Boy", "Girl"].includes(data.category)) throw new Error("Select Boy or Girl for the child.");
    if (data.ageGroup === "Adult") delete data.category;
  }
  if (moduleKey === "advice") data.amount = Number(data.amount);
}

async function saveRecord(event, businessId, moduleKey, existing) {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector('button[type="submit"],button:not([type])');
  setBusy(button, true);
  try {
    const data = Object.fromEntries(new FormData(form).entries());
    validateRecord(data, moduleKey);
    if (moduleKey === "advice" && typeof existing?.caseworkerName === "string") {
      data.caseworkerName = existing.caseworkerName;
    }
    const recordId = existing?.id || (moduleKey === "delivery"
      ? data.deliveryNumber
      : doc(recordPath(businessId, moduleKey)).id);
    const ref = doc(recordPath(businessId, moduleKey), recordId);
    const poId = data.poRecordId || data.poNumber;
    if (moduleKey === "po") {
      const selectedFamilyCase = data.familyCaseSelection;
      delete data.familyCaseSelection;
      delete data.familyCaseBusinessId;
      delete data.familyCasePoRecordId;
      delete data.familyCasePoNumber;
      if (data.ageGroup === "Child" && selectedFamilyCase) {
        const parts = selectedFamilyCase.split("|");
        const [familyCaseBusinessId, familyCasePoRecordId, familyCasePoNumber, ...extraParts] =
          parts.length === 3 ? parts : [parts[0], parts[1], parts[1], ...parts.slice(2)];
        if (!BUSINESSES.some(item => item.id === familyCaseBusinessId)
          || !familyCasePoRecordId
          || !/^[A-Z0-9_-]{1,80}$/.test(familyCasePoNumber || "")
          || extraParts.length > 0) {
          throw new Error("Select a valid Family Case.");
        }
        if (existing && familyCaseBusinessId === businessId && familyCasePoRecordId === existing.id) {
          throw new Error("A record cannot be linked to itself as its Family Case.");
        }
        const familyCase = await getDoc(doc(recordPath(familyCaseBusinessId, "po"), familyCasePoRecordId));
        if (!familyCase.exists() || familyCase.data().archived || familyCase.data().familyCase !== "Yes") {
          throw new Error("The selected Family Case is no longer active. Choose another case.");
        }
        data.familyCaseBusinessId = familyCaseBusinessId;
        data.familyCasePoRecordId = familyCasePoRecordId;
        data.familyCasePoNumber = familyCase.data().poNumber;
      }
    }
    if (moduleKey === "advice" || moduleKey === "delivery") {
      const po = await getDoc(doc(recordPath(businessId, "po"), poId));
      if (!po.exists() || po.data().archived) throw new Error("Select an active PO record belonging to this business.");
      data.poNumber = po.data().poNumber;
      data.poRecordId = po.id;
    }
    const now = serverTimestamp();
    await runTransaction(db, async transaction => {
      const current = await transaction.get(ref);
      if (!existing && current.exists()) throw new Error(`${MODULES[moduleKey].singular} number already exists in this business.`);
      if (existing && !current.exists()) throw new Error("This record is no longer available. Refresh and try again.");
      const payload = {
        ...data,
        ...(existing
          ? { createdAt: existing.createdAt, createdBy: existing.createdBy }
          : { createdAt: now, createdBy: state.user.uid }),
        updatedAt: now, updatedBy: state.user.uid, archived: false
      };
      transaction.set(ref, payload);
    });
    closeModal();
    toast(`${MODULES[moduleKey].singular} ${existing ? "updated" : "created"} successfully.`);
  } catch (error) { showError(error); }
  finally { setBusy(button, false); }
}

async function archiveRecord(businessId, moduleKey, recordId) {
  if (!window.confirm("Archive this record? It will be hidden from regular lists and retained for audit purposes.")) return;
  try {
    await updateDoc(doc(recordPath(businessId, moduleKey), recordId), {
      archived: true, archivedAt: serverTimestamp(), archivedBy: state.user.uid,
      updatedAt: serverTimestamp(), updatedBy: state.user.uid
    });
    toast("Record archived.");
  } catch (error) { showError(error); }
}

async function deleteMigrantRecord(businessId, recordId) {
  const confirmed = window.confirm(
    "Permanently delete this migrant record and all linked Advice and Delivery records, plus any child migrant records that depend on it as a Family Case? This cannot be undone."
  );
  if (!confirmed) return;
  try {
    const result = await httpsCallable(functions, "deleteMigrantRecord")({ businessId, recordId });
    const counts = result.data;
    toast(`Deleted ${counts.migrantRecords} migrant record(s), ${counts.adviceRecords} Advice record(s), and ${counts.deliveryRecords} Delivery record(s).`);
  } catch (error) { showError(error); }
}

function openUserForm(user = null) {
  const editing = Boolean(user);
  const businessChecks = BUSINESSES.map(item => `<label class="check-option"><input type="checkbox" name="businesses" value="${item.id}" ${(user?.businesses || []).includes(item.id) ? "checked" : ""}>${escapeHtml(item.name)}</label>`).join("");
  showModal(editing ? "Edit staff access" : "Create staff account", `<form id="user-form" class="form-stack">
    <div class="form-grid">
      ${editing ? `<label>Email<input value="${escapeHtml(user.email || "")}" disabled></label>` : `<label>Staff email<input name="email" type="email" required></label>`}
      ${editing ? `<label>Display name<input name="displayName" value="${escapeHtml(user.displayName || "")}" minlength="2" maxlength="100" required></label>` : `<label>Display name<input name="displayName" minlength="2" maxlength="100" required></label>`}
      ${!editing ? `<label>Temporary password<input name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required><small>At least 8 characters. Share this securely with the staff member.</small></label>` : ""}
      ${!editing ? `<label>Confirm password<input name="confirmPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></label>` : ""}
      <label>Role<select name="role"><option value="STAFF" ${user?.role !== "ADMIN" ? "selected" : ""}>STAFF</option><option value="ADMIN" ${user?.role === "ADMIN" ? "selected" : ""}>ADMIN</option></select></label>
    </div><fieldset id="business-access-fieldset"><legend>Authorised businesses</legend><div class="check-grid">${businessChecks}</div></fieldset>
    <div class="modal-actions"><button type="button" class="button secondary" data-close>Cancel</button><button class="button primary">${editing ? "Save access" : "Create account"}</button></div></form>`);
  $("#user-form").addEventListener("submit", event => saveUser(event, user));
  const roleSelect = $("#user-form [name='role']");
  const businessFieldset = $("#business-access-fieldset");
  const updateBusinessAccess = () => {
    const isAdmin = roleSelect.value === "ADMIN";
    businessFieldset.disabled = isAdmin;
    businessFieldset.querySelector("legend").textContent = isAdmin
      ? "Authorised businesses (administrators have access to all businesses)"
      : "Authorised businesses";
  };
  roleSelect.addEventListener("change", updateBusinessAccess);
  updateBusinessAccess();
}

async function saveUser(event, existing) {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector("button.primary");
  setBusy(button, true);
  try {
    const formData = new FormData(form);
    const businesses = formData.getAll("businesses");
    const role = formData.get("role");
    if (role === "STAFF" && businesses.length === 0) throw new Error("Assign at least one business to a staff account.");
    if (!existing && formData.get("password") !== formData.get("confirmPassword")) {
      throw new Error("Passwords do not match.");
    }
    if (existing) {
      await httpsCallable(functions, "updateStaffAccess")({
        uid: existing.uid, displayName: formData.get("displayName"), role, businesses
      });
    } else {
      await httpsCallable(functions, "createStaff")({
        email: formData.get("email"), password: formData.get("password"),
        displayName: formData.get("displayName"), role, businesses
      });
    }
    closeModal();
    toast(existing ? "Staff access updated." : "Staff account created.");
    renderUsers();
  } catch (error) { showError(error); }
  finally { setBusy(button, false); }
}

async function deactivateUser(uid) {
  if (!window.confirm("Deactivate this account? The user will no longer be able to sign in.")) return;
  try {
    await httpsCallable(functions, "deactivateStaff")({ uid });
    toast("Staff account deactivated.");
    renderUsers();
  } catch (error) { showError(error); }
}

async function logout() {
  try { await signOut(auth); }
  catch (error) { showError(error); }
}

function closeSidebar() {
  $("#sidebar").classList.remove("open");
  $("#sidebar-scrim").classList.remove("visible");
}

$("#menu-button").addEventListener("click", () => {
  $("#sidebar").classList.add("open");
  $("#sidebar-scrim").classList.add("visible");
});
$("#sidebar-close").addEventListener("click", closeSidebar);
$("#sidebar-scrim").addEventListener("click", closeSidebar);
$("#logout-button").addEventListener("click", logout);

$("#login-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  const errorBox = $("#auth-error");
  errorBox.textContent = "";
  setBusy(button, true, "Signing in…");
  try {
    const data = new FormData(event.currentTarget);
    await signInWithEmailAndPassword(auth, data.get("email"), data.get("password"));
    event.currentTarget.reset();
  } catch (error) {
    errorBox.textContent = error.code === "auth/invalid-credential" || error.code === "auth/user-not-found"
      ? "Email or password is incorrect." : error.message;
  } finally { setBusy(button, false); }
});

onAuthStateChanged(auth, async user => {
  state.unsubs.forEach(unsub => unsub());
  state.unsubs = [];
  state.user = user;
  if (!user) {
    state.profile = null;
    $("#app-shell").classList.add("hidden");
    $("#auth-screen").classList.remove("hidden");
    $("#auth-error").textContent = state.authMessage;
    state.authMessage = "";
    return;
  }
  try {
    const profileSnapshot = await getDoc(doc(db, "users", user.uid));
    if (!profileSnapshot.exists() || profileSnapshot.data().active === false) {
      state.authMessage = "This account is not provisioned or has been deactivated. Contact your administrator.";
      await signOut(auth);
      return;
    }
    state.profile = { uid: user.uid, ...profileSnapshot.data() };
    if (!["ADMIN", "STAFF"].includes(state.profile.role)) throw new Error("Account role is not valid.");
    state.activeView = "dashboard";
    state.loading = true;
    $("#auth-screen").classList.add("hidden");
    $("#app-shell").classList.remove("hidden");
    renderNavigation();
    renderPage();
    startListeners();
    try { await httpsCallable(functions, "logLogin")({}); } catch (error) { console.error("Could not write login audit event.", error); }
  } catch (error) {
    console.error(error);
    if (error.message === "Account role is not valid.") {
      state.authMessage = "Your Firestore profile role must be exactly ADMIN or STAFF. Check users/{your Auth UID}.";
    } else if (error.code === "permission-denied") {
      state.authMessage = "Firestore denied access to your profile. Verify the published rules and users/{your Auth UID} document.";
    } else if (error.code === "unavailable") {
      state.authMessage = "Firestore is unavailable. Check your connection and try again.";
    } else {
      state.authMessage = "Unable to load your account permissions. Contact your administrator.";
    }
    await signOut(auth);
  }
});
