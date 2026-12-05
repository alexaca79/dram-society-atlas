import {key, findMembers, exactMember, parseBottleLabel, parseScore, attendees, newSample, publicationProblems} from "./model.mjs";
import {bottlingTypes, categories, forkChangedProduct, catalogProduct} from "./entities.mjs";
import {markManual, autoSource, reconcileSavedMeeting} from "./research-ui.mjs";

const $ = id => document.getElementById(id);
const state = {catalog: {members: [], distilleries: [], brands: [], organizations: [], bottles: []}, meeting: null, active: null,
  dirty: false, serial: 0, saving: null, saveTimer: null, pollTimer: null, job: null,
  research: [], researchTimer: null, researching: null, publishing: false, labelParse: new Map(), openDetails: new Set()};
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function notice(message = "", error = false) { $("notice").textContent = message; $("notice").classList.toggle("error", error); }
async function api(path, method = "GET", data) {
  const response = await fetch(`/api${path}`, {method, credentials: "same-origin", cache: "no-store",
    headers: {"content-type": "application/json"}, ...(data === undefined ? {} : {body: JSON.stringify(data)})});
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      $("login-panel").hidden = false; $("desk").hidden = true;
    }
    const error = new Error(result.error || `Request failed (${response.status}).`);
    error.status = response.status; throw error;
  }
  return result;
}
function action(callback) {
  return async event => {
    event?.preventDefault();
    try { await callback(event); }
    catch (error) { notice(error.message || "Connection failed. Your unsaved inputs are still here.", true); }
  };
}
function changed(schedule = true) {
  state.dirty = true; state.serial++; $("save-status").textContent = "Unsaved changes";
  clearTimeout(state.saveTimer);
  if (schedule) state.saveTimer = setTimeout(() => { save().catch(error => notice(error.message, true)); }, 900);
}
async function save() {
  clearTimeout(state.saveTimer);
  if ([...$("editor").querySelectorAll("input")].some(input => !input.checkValidity())) throw new Error("Correct the incomplete or invalid input before saving.");
  if (state.saving) { await state.saving; if (state.dirty) return save(); return; }
  if (!state.dirty || !state.meeting) return;
  for (const sample of state.meeting.samples) forkChangedProduct(sample.bottle, state.catalog.bottles);
  const serial = state.serial, meeting = structuredClone(state.meeting);
  $("save-status").textContent = "Saving...";
  state.saving = api(`/meetings/${encodeURIComponent(meeting.id)}`, "PUT", {expectedRevision: meeting.revision, meeting});
  try {
    const saved = await state.saving;
    if (state.meeting?.id === saved.id) {
      reconcileSavedMeeting(state.meeting, meeting, saved);
      for (const sample of saved.samples) {
        if (!sample.bottle.name) continue;
        const index = state.catalog.bottles.findIndex(item => item.id === sample.bottle.id);
        if (index < 0) state.catalog.bottles.push(catalogProduct(sample.bottle));
        else state.catalog.bottles[index] = catalogProduct(sample.bottle);
      }
      state.dirty = state.serial !== serial;
      $("save-status").textContent = state.dirty ? "Unsaved changes" : "Saved";
      if (!state.dirty && !$("editor").querySelector("input:focus, select:focus, textarea:focus")) renderBottle();
    }
  } catch (error) {
    $("save-status").textContent = "Not saved — retry or reload";
    throw error;
  } finally { state.saving = null; }
  pollResearch().catch(error => notice(error.message, true));
}
async function loadCatalog() {
  state.catalog = await api("/catalog");
  memberOptions(); capabilities();
}
function capabilities() {
  const unavailable = state.catalog.capabilities?.publishingConfigured === false;
  $("setup-status").textContent = unavailable
    ? "Publishing setup is incomplete. Drafts can be saved, but the administrator must configure GitHub dispatch before publishing." : "";
  $("publish").disabled = unavailable || state.publishing;
}
function memberOptions() {
  $("member-options").replaceChildren(...findMembers(state.catalog.members, $("member-name").value).slice(0, 40).flatMap(member =>
    [...new Set([member.name, ...(member.aliases ?? [])])].map(name => {
      const option = element("option"); option.value = name; option.label = member.name; return option;
    })));
}
async function loadMeetings() {
  const {meetings} = await api("/meetings");
  const select = $("meeting-picker");
  select.replaceChildren(element("option", "Choose a meeting"));
  select.firstChild.value = "";
  for (const meeting of meetings) {
    const option = element("option", `${meeting.date} · ${meeting.sampleCount} samples`);
    option.value = meeting.id; select.append(option);
  }
  if (state.meeting) select.value = state.meeting.id;
}
async function loadMeeting(id, discard = false) {
  if (state.saving) await state.saving;
  if (state.dirty && !discard && !confirm("Discard your unsaved changes and open another meeting?")) {
    $("meeting-picker").value = state.meeting.id; return;
  }
  clearTimeout(state.saveTimer); clearTimeout(state.pollTimer); clearTimeout(state.researchTimer);
  state.meeting = await api(`/meetings/${encodeURIComponent(id)}`);
  state.dirty = false; state.active = state.meeting.samples[0]?.id ?? null; state.job = null;
  state.labelParse.clear(); state.openDetails.clear();
  $("save-status").textContent = "Saved"; $("publish-status").textContent = ""; $("job-actions").hidden = true;
  state.research = [];
  notice(); render();
  pollResearch().catch(error => notice(error.message, true));
}
function render() {
  capabilities();
  $("editor").hidden = !state.meeting;
  if (!state.meeting) return;
  $("meeting-title").textContent = `Meeting · ${state.meeting.date}`;
  const tabs = state.meeting.samples.map(sample => {
    const button = element("button", `Sample ${sample.number}`);
    button.setAttribute("aria-pressed", String(sample.id === state.active));
    button.onclick = () => { state.active = sample.id; render(); };
    return button;
  });
  $("sample-tabs").replaceChildren(...tabs);
  const table = element("table"), head = element("tr"), body = element("tbody");
  head.append(element("th", "Member"));
  for (const sample of state.meeting.samples) {
    const th = element("th", `Sample ${sample.number}`); th.dataset.sample = sample.id;
    th.classList.toggle("active", sample.id === state.active); head.append(th);
  }
  head.append(element("th", "")); const thead = element("thead"); thead.append(head); table.append(thead, body);
  for (const id of attendees(state.meeting)) {
    const member = state.catalog.members.find(item => item.id === id);
    const tr = element("tr"); tr.append(element("th", member?.name ?? "Unknown member"));
    for (const sample of state.meeting.samples) {
      const cell = element("td"); cell.dataset.sample = sample.id; cell.classList.toggle("active", sample.id === state.active);
      const input = element("input"); input.type = "text"; input.inputMode = "decimal";
      input.setAttribute("aria-label", `${member?.name ?? id}, sample ${sample.number}`);
      input.value = sample.ratings.find(rating => rating.memberId === id)?.score ?? "";
      input.addEventListener("input", () => {
        try {
          const value = parseScore(input.value);
          sample.ratings = sample.ratings.filter(rating => rating.memberId !== id);
          if (value !== null) sample.ratings.push({memberId: id, score: value});
          input.setCustomValidity(""); changed();
        } catch (error) { input.setCustomValidity(error.message); changed(false); }
      });
      cell.append(input); tr.append(cell);
    }
    const cell = element("td"), remove = element("button", "Remove");
    remove.className = "secondary"; remove.onclick = () => {
      if (state.meeting.samples.some(sample => sample.ratings.some(rating => rating.memberId === id))
          && !confirm(`Remove ${member?.name ?? "this member"} and their scores from this meeting?`)) return;
      state.meeting.attendeeIds = attendees(state.meeting).filter(memberId => memberId !== id);
      for (const sample of state.meeting.samples) sample.ratings = sample.ratings.filter(rating => rating.memberId !== id);
      changed(); render();
    };
    cell.append(remove); tr.append(cell); body.append(tr);
  }
  $("scores").replaceChildren(attendees(state.meeting).length ? table : element("p", "Add members above to begin."));
  renderBottle();
}
function field(labelText, value, onChange, options = {}) {
  const label = element("label", labelText, options.wide ? "wide" : "");
  const input = element("input"); input.value = value ?? ""; input.type = options.type ?? "text";
  if (options.list) input.setAttribute("list", options.list);
  if (options.inputMode) input.inputMode = options.inputMode;
  input.addEventListener("input", () => { input.setCustomValidity(""); changed(false); });
  input.addEventListener("change", () => {
    try { onChange(input.value); input.setCustomValidity(""); notice(); changed(); }
    catch (error) { input.setCustomValidity(error.message); notice(error.message, true); }
  });
  label.append(input); return {label, input};
}
function attribution(label, bottle, property) {
  const source = autoSource(bottle, property);
  if (!source) return;
  const hint = element("small", "Auto-filled from ", "muted"), link = element("a", source.site);
  link.href = source.url; link.target = "_blank"; link.rel = "noopener noreferrer";
  hint.append(link); label.append(hint);
  label.addEventListener("change", () => hint.remove(), {once: true});
}
function renderBottle() {
  const target = $("bottle-editor"); target.replaceChildren();
  const sample = state.meeting.samples.find(item => item.id === state.active);
  renderResearch();
  if (!sample) { target.append(element("p", "Add a sample to reveal its bottle.")); return; }
  $("reveal-heading").textContent = `3. Reveal sample ${sample.number}`;
  const bottle = sample.bottle;
  const name = field("Whisky name", bottle.name, value => {
    state.research = state.research.filter(item => item.sampleId !== sample.id);
    const matches = exactMember(state.catalog.bottles, value);
    if (matches.length === 1) {
      sample.bottle = structuredClone(matches[0]);
      if (sample.bottle.id === bottle.id) sample.bottle.notes = bottle.notes;
      state.labelParse.delete(sample.id); state.openDetails.delete(sample.id);
      renderBottle();
    }
    else {
      if (matches.length > 1) throw new Error("Several releases share this label. Use Select release below, or enter a distinct release name.");
      const parsed = parseBottleLabel(value, state.catalog);
      sample.bottle = {...newSample(state.meeting).bottle, name: value.trim(), notes: bottle.notes, ...parsed.bottle};
      parsed.manualFields.forEach(property => markManual(sample.bottle, property));
      state.labelParse.set(sample.id, parsed.details);
      if (parsed.details.length) state.openDetails.add(sample.id);
      renderBottle();
    }
  }, {wide: true, list: "bottle-options"});
  name.input.autocomplete = "off";
  name.input.maxLength = 300;
  name.input.placeholder = "Paste the full bottle label";
  name.input.setAttribute("aria-label", "Whisky name");
  const nameHint = element("small", "Paste the full label, then tap away. Exact releases load first; explicit age, ABV, batch, cask and release details fill automatically.", "muted");
  nameHint.id = `name-help-${sample.id}`;
  name.input.setAttribute("aria-describedby", nameHint.id);
  name.label.append(nameHint);
  const options = element("datalist"); options.id = "bottle-options";
  for (const item of state.catalog.bottles) {
    for (const alias of new Set([item.name, ...(item.aliases ?? [])])) {
      const option = element("option"); option.value = alias; option.label = item.name; options.append(option);
    }
  }
  target.append(name.label, options);
  const parsed = state.labelParse.get(sample.id);
  if (parsed) {
    const summary = parsed.length
      ? `Read from this label: ${parsed.join(" · ")}. Review before saving.`
      : "No explicit age, ABV, batch, cask or release details were found. Add them below or let research check the saved name.";
    target.append(element("p", summary, "wide label-parse"));
  }
  const releaseLabel = element("label", "Select release", "wide"), releases = element("select");
  releases.setAttribute("aria-label", "Select release");
  const empty = element("option", "New whisky / choose a known release"); empty.value = ""; releases.append(empty);
  for (const item of state.catalog.bottles) {
    const caption = [item.name, item.abv ? `${item.abv}%` : "", item.batch ? `Batch ${item.batch}` : "",
      item.caskNumber ? `Cask ${item.caskNumber}` : "", item.id.slice(-6)].filter(Boolean).join(" · ");
    const option = element("option", caption); option.value = item.id; releases.append(option);
  }
  releases.value = bottle.id;
  releases.onchange = () => {
    const selected = state.catalog.bottles.find(item => item.id === releases.value);
    if (!selected) return;
    sample.bottle = {...structuredClone(selected), notes: bottle.id === selected.id ? bottle.notes : ""};
    state.labelParse.delete(sample.id); state.openDetails.delete(sample.id);
    changed(); renderBottle();
  };
  releaseLabel.append(releases); target.append(releaseLabel);
  const distillery = state.catalog.distilleries.find(item => item.id === bottle.distilleryId);
  const dist = field("Distillery (blank if unknown)", distillery?.name, value => {
    const matches = exactMember(state.catalog.distilleries, value);
    if (value.trim() && matches.length !== 1) throw new Error("Select a known distillery or use Add new distillery.");
    bottle.distilleryId = matches[0]?.id ?? null;
    bottle.distilleryIds = bottle.distilleryId ? [bottle.distilleryId] : [];
    markManual(bottle, "distilleryId");
    dist.input.value = matches[0]?.name ?? "";
  }, {list: "distillery-options"});
  const distOptions = element("datalist"); distOptions.id = "distillery-options";
  for (const item of state.catalog.distilleries) {
    for (const name of new Set([item.name, ...(item.aliases ?? [])])) {
      const option = element("option"); option.value = name; option.label = item.name; distOptions.append(option);
    }
  }
  const addDist = element("button", "Add new distillery", "secondary");
  addDist.onclick = action(async () => {
    const value = dist.input.value.trim();
    if (!value) throw new Error("Enter a distillery name first.");
    if (!confirm(`Create distillery "${value}"? Check the spelling before continuing.`)) return;
    const created = await api("/distilleries", "POST", {name: value});
    state.catalog.distilleries.push(created); bottle.distilleryId = created.id; bottle.distilleryIds = [created.id];
    markManual(bottle, "distilleryId");
    dist.input.setCustomValidity(""); notice("Distillery added."); changed(); renderBottle();
  });
  attribution(dist.label, bottle, "distilleryId");
  target.append(dist.label, distOptions, addDist);
  const ageLabel = element("label", "Age statement"), age = element("select");
  age.setAttribute("aria-label", "Age statement");
  for (const [value, caption] of [["unknown", "Unknown"], ["nas", "No age statement (NAS)"], ["years", "Age in years"]]) {
    const option = element("option", caption); option.value = value; age.append(option);
  }
  age.value = bottle.ageStatement; age.onchange = () => {
    bottle.ageStatement = age.value; bottle.ageYears = null;
    markManual(bottle, "ageStatement", "ageYears");
    // A years selection remains unsaved until its required number is entered.
    if (age.value !== "years") changed();
    else { state.dirty = true; state.serial++; clearTimeout(state.saveTimer); $("save-status").textContent = "Enter the age to save"; }
    renderBottle();
  };
  ageLabel.append(age); attribution(ageLabel, bottle, "ageStatement"); target.append(ageLabel);
  if (bottle.ageStatement === "years") {
    const yearsControl = field("Age in years", bottle.ageYears, value => {
    const years = Number(value);
    if (!/^\d+$/.test(value) || !Number.isInteger(years) || years < 1 || years > 200) throw new Error("Enter an age from 1 to 200 years.");
    bottle.ageYears = years;
    markManual(bottle, "ageStatement", "ageYears");
    }, {inputMode: "numeric"});
    attribution(yearsControl.label, bottle, "ageYears");
    target.append(yearsControl.label);
  }
  const details = element("details", undefined, "wide");
  details.open = state.openDetails.has(sample.id);
  details.addEventListener("toggle", () => {
    if (details.open) state.openDetails.add(sample.id);
    else state.openDetails.delete(sample.id);
  });
  details.append(element("summary", "Optional bottle details"));
  const grid = element("div", undefined, "bottle-details"); details.append(grid); target.append(details);
  const contributorsLabel = element("label", "Contributing distilleries (for a known blend)", "wide"), contributors = element("select");
  contributors.multiple = true; contributors.size = 4; contributors.setAttribute("aria-label", "Contributing distilleries");
  for (const item of state.catalog.distilleries) {
    const option = element("option", item.name); option.value = item.id;
    option.selected = (bottle.distilleryIds ?? [bottle.distilleryId]).includes(item.id); contributors.append(option);
  }
  contributors.onchange = () => {
    bottle.distilleryIds = [...contributors.selectedOptions].map(option => option.value).sort();
    bottle.distilleryId = bottle.distilleryIds.length === 1 ? bottle.distilleryIds[0] : null;
    markManual(bottle, "distilleryId");
    dist.input.value = state.catalog.distilleries.find(item => item.id === bottle.distilleryId)?.name ?? "";
    changed();
  };
  contributorsLabel.append(contributors); grid.append(contributorsLabel);
  for (const [collection, property, caption] of [["brands", "brandId", "Brand"],
    ["organizations", "bottlerId", "Bottler / company"], ["organizations", "bottledForId", "Bottled for"]]) {
    const current = state.catalog[collection].find(item => item.id === bottle[property]);
    const control = field(caption, current?.name ?? (property === "bottlerId" ? bottle.bottler : ""), value => {
      const found = exactMember(state.catalog[collection], value);
      if (value.trim() && found.length !== 1 && property !== "bottlerId") throw new Error(`Select an existing ${caption.toLowerCase()} or add it explicitly.`);
      if (found.length > 1) throw new Error("Several companies share that label. Choose a distinct name.");
      bottle[property] = found[0]?.id ?? null;
      if (property === "bottlerId") {
        bottle.bottler = found[0]?.name ?? value.trim();
        markManual(bottle, "bottler");
      }
      control.input.value = found[0]?.name ?? (property === "bottlerId" ? bottle.bottler : "");
    }, {list: `${property}-options`});
    const list = element("datalist"); list.id = `${property}-options`;
    for (const item of state.catalog[collection]) {
      for (const alias of [item.name, ...(item.aliases ?? [])]) {
        const option = element("option"); option.value = alias; option.label = item.name; list.append(option);
      }
    }
    const add = element("button", `Add ${caption.toLowerCase()}`, "secondary");
    add.onclick = action(async () => {
      const value = control.input.value.trim();
      if (!value) throw new Error(`Enter the ${caption.toLowerCase()} name first.`);
      if (!confirm(`Create ${caption.toLowerCase()} "${value}"? Check existing spellings first.`)) return;
      const created = await api(`/${collection}`, "POST", {name: value});
      state.catalog[collection].push(created); bottle[property] = created.id;
      if (property === "bottlerId") bottle.bottler = created.name;
      if (property === "bottlerId") markManual(bottle, "bottler");
      control.input.setCustomValidity(""); changed(); renderBottle();
    });
    if (property === "bottlerId") attribution(control.label, bottle, "bottler");
    grid.append(control.label, list, add);
  }
  for (const [property, caption, values] of [["bottlingType", "Bottling type", bottlingTypes], ["category", "Whisky category", categories]]) {
    const label = element("label", caption), select = element("select"); select.setAttribute("aria-label", caption);
    for (const value of values) { const option = element("option", value.replaceAll("-", " ")); option.value = value; select.append(option); }
    select.value = bottle[property] ?? "unknown";
    select.onchange = () => { bottle[property] = select.value; changed(); };
    label.append(select); grid.append(label);
  }
  const places = ["origin", "country", "region"];
  for (const property of places) {
    const list = element("datalist"); list.id = `${property}-options`;
    const values = new Set(state.catalog.bottles.map(item => String(item[property] ?? "").trim()).filter(Boolean));
    for (const value of [...values].sort((a, b) => a.localeCompare(b))) { const option = element("option"); option.value = value; list.append(option); }
    grid.append(list);
  }
  for (const [property, caption] of [["abv", "ABV (%)"], ["origin", "Origin"], ["country", "Country"], ["region", "Region"],
    ["cask", "Cask maturation"], ["finish", "Cask finish"], ["batch", "Batch"], ["release", "Release / edition"],
    ["caskNumber", "Cask number"], ["distilledYear", "Distilled year"], ["bottledYear", "Bottled year"], ["volumeMl", "Bottle size (ml)"]]) {
    const numeric = ["abv", "distilledYear", "bottledYear", "volumeMl"].includes(property);
    const control = field(caption, bottle[property], value => {
      if (!numeric) {
        bottle[property] = value.trim();
        if (places.includes(property)) markManual(bottle, "origin");
        if (property === "cask") markManual(bottle, "cask");
        return;
      }
      const number = value.trim() ? Number(value) : null, max = property === "abv" ? 100 : property === "volumeMl" ? 100000 : 2200;
      if (number !== null && (!Number.isFinite(number) || number <= 0 || number > max || (property !== "abv" && !Number.isInteger(number))))
        throw new Error(`Enter a valid ${caption.toLowerCase()}, or leave it blank.`);
      bottle[property] = number;
      if (property === "abv") markManual(bottle, "abv");
    }, numeric ? {inputMode: property === "abv" ? "decimal" : "numeric"} : places.includes(property) ? {list: `${property}-options`} : {});
    attribution(control.label, bottle, property);
    grid.append(control.label);
  }
  const notesLabel = element("label", "Private tasting notes (optional)", "wide");
  const notes = element("textarea"); notes.value = bottle.notes ?? ""; notes.rows = 3; notes.maxLength = 10000;
  notes.addEventListener("input", () => { bottle.notes = notes.value; markManual(bottle, "notes"); changed(); });
  notesLabel.append(notes); grid.append(notesLabel);
  if (bottle.flavourTags?.length) target.append(element("p", `Verified flavour keywords: ${bottle.flavourTags.join(", ")}`, "wide muted"));
  if (bottle.distilleryIds?.length > 1) {
    grid.append(element("p", `Contributing distilleries: ${bottle.distilleryIds.map(id => state.catalog.distilleries.find(item => item.id === id)?.name ?? id).join(", ")}`, "wide"));
  }
  if (bottle.identityIssues?.length) target.append(element("p", `Needs review: ${bottle.identityIssues.join(" ")}`, "wide muted"));
}
function renderResearch() {
  const sample = state.meeting?.samples.find(item => item.id === state.active);
  const item = state.research.find(item => item.sampleId === sample?.id);
  const target = $("research-suggestions"); target.replaceChildren();
  $("research-status").textContent = state.catalog.capabilities?.researchConfigured === false
    ? "Automatic research is not configured yet. Enter details manually; draft saving still works."
    : !sample?.bottle.name ? "Reveal and save the whisky name to start research."
    : !item || item.status === "idle" ? "Only new whisky names are researched; known releases keep their recorded details."
    : `Research: ${item.status.replaceAll("_", " ")}${item.error ? ` — ${item.error}` : ""}`;
  for (const suggestion of item?.suggestions ?? []) {
    const paragraph = element("p", `Suggested ${suggestion.field}: ${suggestion.value}. Not added to the catalogue. `, "muted");
    const source = autoSource({fieldSources: {suggestion: suggestion.url}}, "suggestion");
    if (source) {
      const link = element("a", "Check source"); link.href = source.url; link.target = "_blank"; link.rel = "noopener noreferrer";
      paragraph.append(link);
    }
    target.append(paragraph);
  }
}
async function pollResearch(attempt = 0) {
  clearTimeout(state.researchTimer);
  if (!state.meeting || document.hidden) return;
  if (state.researching) return state.researching;
  const id = state.meeting.id;
  state.researching = (async () => {
    const result = await api(`/meetings/${encodeURIComponent(id)}/research`);
    if (state.meeting?.id !== id) return;
    if (!Array.isArray(result.samples) || !Number.isInteger(result.meetingRevision)) throw new Error("Invalid research status response.");
    state.research = result.samples;
    renderResearch();
    const safeToRefresh = () => state.meeting?.id === id && !state.dirty && !state.saving
      && !$("editor").querySelector("input:focus, select:focus, textarea:focus");
    if (safeToRefresh() && result.samples.some(item => Object.keys(item.autoFields).length)) {
      const serial = state.serial;
      const latest = await api(`/meetings/${encodeURIComponent(id)}`);
      if (safeToRefresh() && state.serial === serial && latest.revision >= state.meeting.revision
          && JSON.stringify(latest) !== JSON.stringify(state.meeting)) {
        state.meeting = latest;
        for (const sample of latest.samples) {
          const index = state.catalog.bottles.findIndex(item => item.id === sample.bottle.id);
          if (index < 0) state.catalog.bottles.push(catalogProduct(sample.bottle));
          else state.catalog.bottles[index] = catalogProduct(sample.bottle);
        }
        render();
      }
    }
    if (attempt < 60 && !document.hidden && state.meeting?.id === id) {
      state.researchTimer = setTimeout(() => { pollResearch(attempt + 1).catch(error => notice(error.message, true)); }, 5000);
    }
  })();
  try { await state.researching; } finally { state.researching = null; }
}
async function pollJob(attempt = 0) {
  clearTimeout(state.pollTimer);
  if (!state.job) return;
  state.job = await api(`/jobs/${encodeURIComponent(state.job.id)}`);
  $("job-actions").hidden = false;
  $("publish-status").textContent = state.job.status === "published" ? "Published — the public ledger is updated."
    : state.job.status === "failed" ? state.job.error || "Publication failed. Retry is available."
    : attempt >= 30 ? "Still publishing. Use Check publication for an update." : `${state.job.status === "queued" ? "Queued" : "Publishing"} — your draft is saved.`;
  $("retry-job").hidden = state.job.status !== "failed";
  if (["queued", "publishing"].includes(state.job.status) && attempt < 30 && !document.hidden) {
    state.pollTimer = setTimeout(() => { pollJob(attempt + 1).catch(error => notice(error.message, true)); }, 5000);
  }
}
$("login-form").onsubmit = action(async () => {
  await api("/login", "POST", {password: $("password").value});
  $("password").value = ""; await openDesk();
});
async function openDesk() {
  await loadCatalog(); await loadMeetings();
  $("login-panel").hidden = true; $("desk").hidden = false; $("logout").hidden = false; notice();
  if (state.meeting) render();
}
$("logout").onclick = action(async () => {
  if (state.dirty && !confirm("Sign out and discard unsaved changes?")) return;
  await api("/logout", "POST", {}); clearTimeout(state.saveTimer); clearTimeout(state.pollTimer); clearTimeout(state.researchTimer);
  state.meeting = null; state.dirty = false; state.job = null;
  $("desk").hidden = true; $("login-panel").hidden = false; $("logout").hidden = true;
});
$("new-meeting").onsubmit = action(async () => {
  if (state.dirty) await save();
  const meeting = await api("/meetings", "POST", {date: $("meeting-date").value});
  await loadMeetings(); await loadMeeting(meeting.id);
  $("meeting-picker").value = meeting.id;
});
$("meeting-picker").onchange = action(async () => { if ($("meeting-picker").value) await loadMeeting($("meeting-picker").value); });
$("reload").onclick = action(async () => {
  if (!state.dirty || confirm("Discard unsaved changes and reload the last saved draft?")) await loadMeeting(state.meeting.id, true);
});
$("member-name").oninput = memberOptions;
$("add-member").onsubmit = action(async () => {
  const value = $("member-name").value.trim(); if (!value) throw new Error("Enter a member name.");
  const matches = exactMember(state.catalog.members, value);
  if (matches.length > 1) throw new Error("This alias matches more than one person. Choose their full canonical name.");
  let member = matches[0];
  if (!member) {
    if (!confirm(`Create a new member "${value}"? Similar names are not automatically merged.`)) return;
    member = await api("/members", "POST", {name: value}); state.catalog.members.push(member);
  }
  state.meeting.attendeeIds = [...new Set([...attendees(state.meeting), member.id])];
  $("member-name").value = ""; memberOptions(); changed(); render();
});
$("add-sample").onclick = () => {
  const sample = newSample(state.meeting); state.meeting.samples.push(sample); state.active = sample.id; changed(); render();
};
$("save").onclick = action(async () => { await save(); notice("Draft saved."); });
$("publish").onclick = action(async () => {
  if (state.catalog.capabilities?.publishingConfigured === false) throw new Error("Publishing setup is incomplete. Your draft can still be saved.");
  const invalid = [...$("editor").querySelectorAll("input")].find(input => !input.checkValidity());
  if (invalid) { invalid.reportValidity(); throw new Error("Correct the highlighted input before publishing."); }
  const problems = publicationProblems(state.meeting);
  if (problems.length) throw new Error(problems.join(" "));
  state.publishing = true; capabilities();
  try {
    await save();
    if (state.dirty) await save();
    if (!confirm(`Publish ${state.meeting.samples.length} samples for ${state.meeting.date}? Member scores will be public.`)) return;
    state.job = await api(`/meetings/${encodeURIComponent(state.meeting.id)}/publish`, "POST", {
      expectedRevision: state.meeting.revision, idempotencyKey: `publish:${state.meeting.id}:${state.meeting.revision}`,
    });
    await pollJob();
  } finally { state.publishing = false; capabilities(); }
});
$("check-research").onclick = action(() => pollResearch());
$("check-job").onclick = action(() => pollJob());
$("retry-job").onclick = action(async () => { state.job = await api(`/jobs/${encodeURIComponent(state.job.id)}/retry`, "POST", {}); await pollJob(); });
window.addEventListener("beforeunload", event => { if (state.dirty || state.saving) { event.preventDefault(); event.returnValue = ""; } });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { clearTimeout(state.pollTimer); clearTimeout(state.researchTimer); }
  else if (state.meeting) pollResearch().catch(error => notice(error.message, true));
});
const date = new Date(); date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
$("meeting-date").value = date.toISOString().slice(0, 10);
action(async () => { if ((await api("/session")).authenticated) await openDesk(); })();
