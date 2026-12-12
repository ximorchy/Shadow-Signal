const $ = (selector) => document.querySelector(selector);
const LEVELS = ["A1", "A2", "B1", "B2", "C1"];
const TOPICS = [
  ["everyday", "Повседневное"], ["travel", "Путешествия"], ["food", "Еда"],
  ["work", "Работа"], ["education", "Учёба"], ["health", "Здоровье"],
  ["nature", "Природа"], ["home", "Дом"], ["people", "Люди"],
];
const SKILLS = [
  ["general", "Обычные фразы"], ["question", "Вопросы"], ["past", "Прошедшее время"],
  ["future", "Будущее время"], ["modal", "Модальные глаголы"], ["conditional", "Условия"],
  ["negative", "Отрицания"], ["articles", "Артикли"], ["connected", "Связная речь"],
];
const STORAGE = {
  profiles: "shadow-signal.profiles.v1",
  activeProfile: "shadow-signal.active-profile.v1",
  profileTourSeen: "shadow-signal.profile-tour.seen.v1",
  profileTourPending: "shadow-signal.profile-tour.pending.v1",
  legacyProgress: "shadow-signal.progress.v1",
  legacyCustom: "shadow-signal.custom.v1",
};

let catalog = [];
let builtInCatalog = [];
let realPhrases = [];
let profiles = [];
let activeProfile = null;
let pendingLegacyData = null;
let profileTourIndex = 0;
let profileTourTarget = null;
let practiceMode = "ai";
let selectedLevel = "A1";
let phraseIndex = 0;
let phraseOrders = new Map();
let reviewMode = false;
let reviewPhrasePassed = false;
let selectedTopic = "all";
let selectedSkill = "all";
let failedAttempts = 0;
const REVEAL_AFTER_FAILURES = 5;
let selectedSpeed = 1;
let mediaRecorder = null;
let mediaStream = null;
let recordedChunks = [];
let recordingStarted = 0;
let recordingTimer = null;
let heardPhrase = false;
let revealed = false;
let phraseSolved = false;
let status = null;
let toastTimer = null;
let phraseAudioUrl = null;
let phrasePlayer = null;
let learnedWords = new Set();
let recordingProcessing = false;

function safeRead(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function sendProfileLog(event, details = {}, profile = activeProfile) {
  if (!profile) return;
  fetch("/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile_id: profile.id, profile_name: profile.name, event, details }),
    keepalive: true,
  }).catch(() => {});
}
function sendClientError(source, message, stack = "") {
  fetch("/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      event: "client_error", source, message: String(message || "Ошибка клиента").slice(0, 1000),
      stack: String(stack || "").slice(0, 4000), profile_id: activeProfile?.id, profile_name: activeProfile?.name,
    }),
    keepalive: true,
  }).catch(() => {});
}
function makeProfile(name) {
  return {
    id: globalThis.crypto?.randomUUID?.() || `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    namedByUser: true,
    level: "A1",
    mode: "ai",
    topic: "all",
    skill: "all",
    custom: [],
    dailyUnique: {},
    legacyDailyCount: {},
    stats: {},
  };
}
function persistProfiles() {
  if (!profiles.length || !activeProfile) return;
  try {
    localStorage.setItem(STORAGE.profiles, JSON.stringify(profiles));
    localStorage.setItem(STORAGE.activeProfile, activeProfile.id);
  } catch { showToast("Не удалось сохранить профиль в этом браузере."); }
}
function initializeProfiles() {
  const savedProfiles = safeRead(STORAGE.profiles, []);
  profiles = Array.isArray(savedProfiles) ? savedProfiles.filter(item => item && typeof item === "object") : [];
  const generatedDefault = profiles.length === 1 && profiles[0].name === "Основной" && !profiles[0].namedByUser;
  if (generatedDefault) {
    const previous = profiles[0];
    pendingLegacyData = {
      level: previous.level,
      mode: previous.mode,
      topic: previous.topic,
      skill: previous.skill,
      custom: previous.custom,
      dailyUnique: previous.dailyUnique,
      legacyDailyCount: previous.legacyDailyCount,
      stats: previous.stats,
    };
    profiles = [];
    activeProfile = null;
    return false;
  } else if (!profiles.length) {
    pendingLegacyData = {
      custom: safeRead(STORAGE.legacyCustom, []),
      legacyDailyCount: safeRead(STORAGE.legacyProgress, {}),
    };
    activeProfile = null;
    return false;
  }
  profiles.forEach(item => {
    item.namedByUser = true;
    item.id = typeof item.id === "string" && item.id ? item.id : makeProfile("Профиль").id;
    item.name = String(item.name || "Профиль").slice(0, 32);
    item.custom = Array.isArray(item.custom) ? item.custom : [];
    item.level = LEVELS.includes(item.level) || (item.level === "CUSTOM" && item.custom.length) ? item.level : "A1";
    item.mode = item.mode === "real" ? "real" : "ai";
    item.topic = TOPICS.some(([key]) => key === item.topic) ? item.topic : "all";
    item.skill = SKILLS.some(([key]) => key === item.skill) ? item.skill : "all";
    item.dailyUnique = item.dailyUnique && typeof item.dailyUnique === "object" ? item.dailyUnique : {};
    item.legacyDailyCount = item.legacyDailyCount && typeof item.legacyDailyCount === "object" ? item.legacyDailyCount : {};
    item.stats = item.stats && typeof item.stats === "object" ? item.stats : {};
  });
  const activeId = localStorage.getItem(STORAGE.activeProfile);
  activeProfile = profiles.find(item => item.id === activeId) || profiles[0];
  selectedLevel = activeProfile.level;
  practiceMode = activeProfile.mode;
  selectedTopic = activeProfile.topic;
  selectedSkill = activeProfile.skill;
  persistProfiles();
  return true;
}
function saveProfile() {
  if (!activeProfile) return;
  activeProfile.level = selectedLevel;
  activeProfile.mode = practiceMode;
  activeProfile.topic = selectedTopic;
  activeProfile.skill = selectedSkill;
  persistProfiles();
}
function customPhrases() { return activeProfile?.custom || []; }
function profileStats() { return activeProfile?.stats || {}; }
function statKey(mode, item) { return `${mode}:${item.id}`; }
function itemTopic(item) { return TOPICS.some(([key]) => key === item.topic) ? item.topic : "everyday"; }
function itemSkills(item) { return Array.isArray(item.skills) && item.skills.length ? item.skills : ["general"]; }
function matchesFilters(item) {
  return (selectedTopic === "all" || itemTopic(item) === selectedTopic)
    && (selectedSkill === "all" || itemSkills(item).includes(selectedSkill));
}
function renderProfiles() {
  const select = $("#profile-select");
  select.replaceChildren();
  if (!activeProfile) {
    select.add(new Option("Создай профиль", ""));
    select.disabled = true;
    $("#add-profile").disabled = true;
    $("#replay-profile-tour").disabled = true;
    return;
  }
  profiles.forEach(item => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.name;
    select.append(option);
  });
  select.value = activeProfile.id;
  select.disabled = false;
  $("#add-profile").disabled = false;
  $("#replay-profile-tour").disabled = false;
}
function renderFilters() {
  const topic = $("#topic-filter"), skill = $("#skill-filter");
  const source = practiceMode === "real" ? realPhrases : catalog;
  const currentItems = source.filter(item => item.level === selectedLevel);
  if (!currentItems.length) return;
  const availableTopics = new Set(currentItems.map(itemTopic));
  const availableSkills = new Set(currentItems.flatMap(itemSkills));
  topic.replaceChildren(new Option("Все темы", "all"));
  skill.replaceChildren(new Option("Любой тип", "all"));
  for (const [value, label] of TOPICS) if (availableTopics.has(value)) topic.add(new Option(label, value));
  for (const [value, label] of SKILLS) if (availableSkills.has(value)) skill.add(new Option(label, value));
  if (!availableTopics.has(selectedTopic)) selectedTopic = "all";
  if (!availableSkills.has(selectedSkill)) selectedSkill = "all";
  topic.value = selectedTopic;
  skill.value = selectedSkill;
}
function createProfile(name) {
  if (recordingProcessing || mediaRecorder?.state === "recording") {
    showToast("Дождись завершения записи перед созданием профиля.");
    return;
  }
  const cleanName = name.trim().slice(0, 32);
  if (!cleanName) return showToast("Введи имя профиля.");
  if (profiles.some(item => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())) {
    return showToast("Профиль с таким именем уже есть.");
  }
  const firstProfile = profiles.length === 0;
  const next = makeProfile(cleanName);
  if (!profiles.length && pendingLegacyData) {
    next.level = LEVELS.includes(pendingLegacyData.level) || (pendingLegacyData.level === "CUSTOM" && Array.isArray(pendingLegacyData.custom) && pendingLegacyData.custom.length)
      ? pendingLegacyData.level : "A1";
    next.mode = pendingLegacyData.mode === "real" ? "real" : "ai";
    next.topic = TOPICS.some(([key]) => key === pendingLegacyData.topic) ? pendingLegacyData.topic : "all";
    next.skill = SKILLS.some(([key]) => key === pendingLegacyData.skill) ? pendingLegacyData.skill : "all";
    next.custom = Array.isArray(pendingLegacyData.custom) ? pendingLegacyData.custom : [];
    next.legacyDailyCount = pendingLegacyData.legacyDailyCount && typeof pendingLegacyData.legacyDailyCount === "object"
      ? pendingLegacyData.legacyDailyCount : {};
    next.dailyUnique = pendingLegacyData.dailyUnique && typeof pendingLegacyData.dailyUnique === "object" ? pendingLegacyData.dailyUnique : {};
    next.stats = pendingLegacyData.stats && typeof pendingLegacyData.stats === "object" ? pendingLegacyData.stats : {};
    pendingLegacyData = null;
  }
  profiles.push(next);
  sendProfileLog("profile_created", { level: next.level }, next);
  switchProfile(next.id);
  $("#profile-dialog").close();
  $("#profile-name").value = "";
  if (firstProfile) {
    try { localStorage.setItem(STORAGE.profileTourPending, "1"); } catch {}
    startProfileTour();
  }
  showToast(`Профиль «${cleanName}» создан.`);
}
function openProfileDialog(firstProfile = profiles.length === 0) {
  const closeButton = $("#profile-dialog .dialog-close");
  closeButton.hidden = firstProfile;
  $("#profile-dialog-kicker").textContent = firstProfile ? "ПЕРВЫЙ ШАГ" : "НОВЫЙ ПРОФИЛЬ";
  $("#profile-dialog-title").textContent = firstProfile ? "Создай первый профиль" : "Добавить профиль";
  $("#profile-dialog-copy").textContent = firstProfile
    ? "У каждого профиля будут свои уровень, фразы и прогресс. Профили помогают заниматься по очереди, не смешивая результаты."
    : "Создай отдельный маршрут для другого профиля. Чтобы переключиться, выбери его название в списке сверху. Кнопка ＋ рядом со списком добавит ещё один профиль.";
  $("#save-profile").textContent = firstProfile ? "Создать профиль и начать →" : "Создать профиль →";
  $("#profile-name").value = "";
  $("#profile-dialog").showModal();
  $("#profile-name").focus();
}
const PROFILE_TOUR_STEPS = [
  { target: "#profile-select", title: "Активный профиль", copy: "Здесь видно, какой профиль открыт. Выбери другое название, чтобы переключиться и продолжить с его уровнем и прогрессом." },
  { target: "#add-profile", title: "Добавить профиль", copy: "Нажми «＋», задай название — и в новом профиле будут свои уровень, фразы и история практики." },
  { target: "#level-list", title: "Выбери уровень", copy: "Начни с подходящего уровня. Выбор запомнится для этого профиля и не изменит маршрут остальных." },
  { target: "#session-card", title: "Следи за прогрессом", copy: "Здесь собраны уникальные фразы и точность. Если фраза даётся трудно, она появится в списке повторения." },
];
function positionProfileTour() {
  if (!profileTourTarget || $("#profile-tour").hidden) return;
  const rect = profileTourTarget.getBoundingClientRect();
  const pad = 8;
  const x = Math.max(8, rect.left - pad), y = Math.max(8, rect.top - pad);
  const right = Math.min(innerWidth - 8, rect.right + pad), bottom = Math.min(innerHeight - 8, rect.bottom + pad);
  const focus = $("#tour-focus");
  Object.assign(focus.style, { left: `${x}px`, top: `${y}px`, width: `${Math.max(0, right - x)}px`, height: `${Math.max(0, bottom - y)}px` });
  Object.assign($("#tour-dim-top").style, { left: "0", top: "0", width: "100%", height: `${y}px` });
  Object.assign($("#tour-dim-bottom").style, { left: "0", top: `${bottom}px`, width: "100%", height: `${Math.max(0, innerHeight - bottom)}px` });
  Object.assign($("#tour-dim-left").style, { left: "0", top: `${y}px`, width: `${x}px`, height: `${bottom - y}px` });
  Object.assign($("#tour-dim-right").style, { left: `${right}px`, top: `${y}px`, width: `${Math.max(0, innerWidth - right)}px`, height: `${bottom - y}px` });

  const card = $("#tour-card"), cardWidth = card.offsetWidth, cardHeight = card.offsetHeight;
  const belowTop = rect.bottom + 18;
  const aboveTop = rect.top - cardHeight - 18;
  const side = belowTop + cardHeight <= innerHeight - 12 || aboveTop < 12 ? "bottom" : "top";
  const top = side === "bottom" ? Math.min(belowTop, innerHeight - cardHeight - 12) : Math.max(12, aboveTop);
  const left = Math.max(12, Math.min(innerWidth - cardWidth - 12, rect.left + rect.width / 2 - cardWidth / 2));
  card.dataset.side = side;
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  card.style.setProperty("--tour-arrow-x", `${Math.max(22, Math.min(cardWidth - 22, rect.left + rect.width / 2 - left))}px`);
}
function renderProfileTourStep() {
  const step = PROFILE_TOUR_STEPS[profileTourIndex];
  profileTourTarget?.classList.remove("tour-target");
  profileTourTarget = document.querySelector(step.target);
  if (!profileTourTarget) return finishProfileTour();
  profileTourTarget.classList.add("tour-target");
  $("#tour-counter").textContent = `${String(profileTourIndex + 1).padStart(2, "0")} / ${String(PROFILE_TOUR_STEPS.length).padStart(2, "0")}`;
  $("#tour-progress-fill").style.width = `${((profileTourIndex + 1) / PROFILE_TOUR_STEPS.length) * 100}%`;
  $("#tour-title").textContent = step.title;
  $("#tour-copy").textContent = step.copy;
  $("#tour-previous").disabled = profileTourIndex === 0;
  $("#tour-next").textContent = profileTourIndex === PROFILE_TOUR_STEPS.length - 1 ? "Начать →" : "Далее →";
  profileTourTarget.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  requestAnimationFrame(positionProfileTour);
  $("#tour-next").focus({ preventScroll: true });
}
function startProfileTour(force = false) {
  if (!force && localStorage.getItem(STORAGE.profileTourSeen) === "1") return;
  $("#profile-tour").hidden = false;
  profileTourIndex = 0;
  renderProfileTourStep();
}
function finishProfileTour() {
  profileTourTarget?.classList.remove("tour-target");
  profileTourTarget = null;
  $("#profile-tour").hidden = true;
  try {
    localStorage.setItem(STORAGE.profileTourSeen, "1");
    localStorage.removeItem(STORAGE.profileTourPending);
  } catch {}
}
function setupProfileTourEvents() {
  $("#tour-next").addEventListener("click", () => {
    if (profileTourIndex === PROFILE_TOUR_STEPS.length - 1) finishProfileTour();
    else { profileTourIndex += 1; renderProfileTourStep(); }
  });
  $("#tour-previous").addEventListener("click", () => {
    if (profileTourIndex > 0) { profileTourIndex -= 1; renderProfileTourStep(); }
  });
  $("#tour-skip").addEventListener("click", finishProfileTour);
  window.addEventListener("resize", positionProfileTour);
  window.addEventListener("scroll", positionProfileTour, true);
  document.addEventListener("keydown", event => {
    if ($("#profile-tour").hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      finishProfileTour();
    }
    if (event.key === "Tab") {
      const buttons = [...$("#profile-tour").querySelectorAll("button:not(:disabled)")];
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
}
function switchProfile(id) {
  const next = profiles.find(item => item.id === id);
  if (!next || next === activeProfile) return;
  if (recordingProcessing || mediaRecorder?.state === "recording") {
    $("#profile-select").value = activeProfile.id;
    showToast("Дождись завершения записи перед сменой профиля.");
    return;
  }
  resetPhrase();
  activeProfile = next;
  selectedLevel = next.level;
  practiceMode = next.mode;
  selectedTopic = next.topic;
  selectedSkill = next.skill;
  reviewMode = false;
  reviewPhrasePassed = false;
  phraseIndex = 0;
  phraseOrders.clear();
  catalog = [...builtInCatalog, ...customPhrases()];
  $("#mode-ai").classList.toggle("selected", practiceMode === "ai");
  $("#mode-real").classList.toggle("selected", practiceMode === "real");
  $("#mode-ai").setAttribute("aria-pressed", String(practiceMode === "ai"));
  $("#mode-real").setAttribute("aria-pressed", String(practiceMode === "real"));
  renderProfiles();
  renderFilters();
  renderLevels();
  renderProgress();
  renderPhrase();
  persistProfiles();
  sendProfileLog("profile_activated", { level: selectedLevel, mode: practiceMode }, next);
}
function reviewItems() {
  const source = practiceMode === "real" ? realPhrases : catalog;
  return source.filter(item => item.level === selectedLevel && matchesFilters(item))
    .filter(item => {
      const stat = profileStats()[statKey(practiceMode, item)];
      return stat?.nextReviewAt && stat.nextReviewAt <= Date.now();
    });
}
function renderReviewButton() {
  const button = $("#review-button");
  const items = reviewItems();
  button.hidden = !reviewMode && !items.length;
  button.querySelector("#review-count").textContent = String(items.length);
  button.firstChild.textContent = reviewMode ? "Выйти из повтора" : "Повторить сложные ";
}
function shuffled(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function activePhrases() {
  const key = `${activeProfile?.id}:${practiceMode}:${selectedLevel}:${selectedTopic}:${selectedSkill}:${reviewMode}`;
  if (!phraseOrders.has(key)) {
    const source = practiceMode === "real" ? realPhrases : catalog;
    let items = source.filter(item => item.level === selectedLevel && matchesFilters(item));
    if (reviewMode) {
      items = items.filter(item => {
        const stat = profileStats()[statKey(practiceMode, item)];
        return stat?.nextReviewAt && stat.nextReviewAt <= Date.now();
      }).sort((a, b) => profileStats()[statKey(practiceMode, a)].nextReviewAt - profileStats()[statKey(practiceMode, b)].nextReviewAt);
    }
    phraseOrders.set(key, reviewMode ? items : shuffled(items));
  }
  return phraseOrders.get(key);
}
function phrase() { return activePhrases()[phraseIndex] || activePhrases()[0]; }
function placeNextButton(nextToReveal) {
  const button = $("#next-button");
  const destination = nextToReveal ? $("#next-button-slot") : $("#navigation");
  destination.append(button);
  button.hidden = false;
  button.disabled = recordingProcessing;
}
function escapeText(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
function tokens(text) { return text.match(/\p{L}+(?:['’][\p{L}]+)*/gu) || []; }
function normalized(word) { return word.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’]/g, "'").replace(/[^a-z']/g, ""); }

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

async function checkEngine() {
  const element = $("#engine-status");
  try {
    status = await fetch("/api/status", { cache: "no-store" }).then(response => response.json());
    if (status.ok) {
      element.className = "engine-status online";
      element.innerHTML = `<span class="status-light"></span><span>ASR · ${escapeText(status.model)}</span>`;
      $("#record-button").disabled = !heardPhrase;
      if (!status.tts_ok) {
        $("#listen-button").title = "Не найдена модель Piper. Перезапусти ./run.sh.";
        $("#listen-button").disabled = true;
      }
    } else {
      element.className = "engine-status offline";
      element.innerHTML = '<span class="status-light"></span><span>НУЖНА УСТАНОВКА · СМ. README</span>';
      $("#record-button").disabled = true;
      $("#record-button").title = "Запусти ./run.sh и перезапусти приложение.";
    }
  } catch {
    element.className = "engine-status offline";
    element.innerHTML = '<span class="status-light"></span><span>СЕРВЕР НЕ ОТВЕЧАЕТ</span>';
    $("#record-button").disabled = true;
    sendClientError("engine_status", "Не удалось получить состояние движка.");
  }
}

function renderLevels() {
  const parent = $("#level-list");
  parent.replaceChildren();
  const counts = Object.fromEntries([...LEVELS, "CUSTOM"].map(level => [
    level,
    catalog.filter(item => item.level === level).length
      + (level === "CUSTOM" ? 0 : realPhrases.filter(item => item.level === level).length),
  ]));
  const items = [...LEVELS];
  if (practiceMode === "ai" && counts.CUSTOM) items.push("CUSTOM");
  items.forEach((level, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `level-button${selectedLevel === level ? " active" : ""}`;
    button.setAttribute("aria-pressed", String(selectedLevel === level));
    const label = level === "CUSTOM" ? "МОИ ФРАЗЫ" : level;
    button.innerHTML = `<span class="level-left"><span class="level-index">${String(index + 1).padStart(2, "0")}</span><span>${label}</span></span><span class="level-count">${String(counts[level]).padStart(2, "0")}</span>`;
    button.addEventListener("click", () => {
      selectedLevel = level;
      reviewMode = false;
      phraseIndex = 0;
      phraseOrders.clear();
      renderFilters();
      saveProfile();
      sendProfileLog("settings_changed", { level: selectedLevel });
      resetPhrase();
      renderLevels();
      renderPhrase();
    });
    parent.append(button);
  });
}

function renderPhrase() {
  const item = phrase();
  if (!item) {
    $("#lesson-title").textContent = reviewMode ? "Нет фраз для повтора" : "Нет фраз по фильтру";
    $("#word-display").replaceChildren();
    $("#phrase-index").textContent = "00";
    $("#phrase-total").textContent = "00";
    $("#result-panel").hidden = true;
    $("#coach-message").textContent = reviewMode ? "Можно выйти из повтора или изменить фильтры." : "Измени фильтры или выбери другой уровень.";
    $("#listen-button").disabled = true;
    $("#record-button").disabled = true;
    $("#reveal-button").disabled = true;
    $("#next-button").hidden = true;
    $("#next-button").disabled = true;
    $("#previous-button").disabled = true;
    renderReviewButton();
    return;
  }
  reviewPhrasePassed = false;
  const words = tokens(item.text);
  $("#lesson-title").textContent = reviewMode ? `Повтор · ${item.title}` : practiceMode === "real" ? "Real Speaker Recording" : item.title;
  $("#current-level-label").textContent = item.level === "CUSTOM" ? "MY" : item.level;
  $("#phrase-index").textContent = String(phraseIndex + 1).padStart(2, "0");
  $("#phrase-total").textContent = String(activePhrases().length).padStart(2, "0");
  $("#listen-time").textContent = `~${Math.max(2, Math.ceil(words.length * 0.37))} SEC`;
  const credit = $("#source-credit");
  if (practiceMode === "real") {
    const licenseSlug = item.license === "CC0 1.0" ? "publicdomain/zero" : `licenses/${item.license.replace(/^CC /, "").replace(/\s+\d+\.\d+$/, "").toLowerCase().replaceAll(" ", "-")}`;
    const version = item.license.match(/\d+\.\d+/)?.[0] || "1.0";
    const licenseUrl = `https://creativecommons.org/${licenseSlug}/${version}/`;
    const speakerUrl = item.attribution_url || `https://tatoeba.org/en/user/profile/${encodeURIComponent(item.speaker)}`;
    credit.innerHTML = `Запись: <a href="${escapeText(speakerUrl)}" target="_blank" rel="noopener noreferrer">${escapeText(item.speaker)}</a> · <a href="${escapeText(licenseUrl)}" target="_blank" rel="noopener noreferrer">${escapeText(item.license)}</a> · Tatoeba`;
    credit.hidden = false;
  } else {
    credit.replaceChildren();
    credit.hidden = true;
  }
  $("#add-phrase").hidden = practiceMode !== "ai";
  const display = $("#word-display");
  display.replaceChildren();
  words.forEach((word, index) => {
    const chip = document.createElement("span");
    chip.className = "word-chip masked";
    chip.dataset.index = String(index);
    chip.textContent = "····";
    chip.setAttribute("aria-label", "Скрытое слово");
    display.append(chip);
  });
  $("#result-panel").hidden = true;
  $("#recording-meter").hidden = true;
    $("#reveal-button").disabled = true;
  placeNextButton(false);
  heardPhrase = false;
  $("#coach-message").textContent = "Надень наушники, включи фразу и улови ритм речи.";
  $("#listen-button").disabled = false;
  $("#record-button").disabled = !status?.ok || !heardPhrase;
  $("#record-button").classList.remove("recording");
  $("#record-button").innerHTML = '<span class="mic-icon">●</span> Записать повтор';
  $("#listen-button").disabled = practiceMode === "ai" && !status?.tts_ok;
  $("#listen-button").innerHTML = practiceMode === "real"
    ? '<span class="play-icon">▶</span> Слушать запись'
    : '<span class="play-icon">▶</span> Слушать фразу';
  revealed = false;
  phraseSolved = false;
  failedAttempts = 0;
  learnedWords = new Set();
  if (phrasePlayer) phrasePlayer.pause();
  renderReviewButton();
}

function revealPhrase() {
  if ($("#reveal-button").disabled) return;
  const words = tokens(phrase().text);
  $("#word-display").replaceChildren(...words.map(word => {
    const chip = document.createElement("span");
    chip.className = "word-chip";
    chip.textContent = word;
    return chip;
  }));
  revealed = true;
  $("#coach-message").textContent = "Сверь текст со своим слуховым образом. Повтори фразу, когда будешь готов.";
}

async function speakPhrase() {
  const button = $("#listen-button");
  const item = phrase();
  if (practiceMode === "real") {
    button.disabled = true;
    await playPhraseAudio(button, `/data/real_speakers/${encodeURIComponent(item.audio)}`);
    return;
  }
  if (!status?.tts_ok) {
    showToast("Не найден движок озвучивания. Перезапусти ./run.sh.");
    return;
  }
  button.disabled = true;
  const audioMatchesPhrase = phraseAudioUrl && phraseAudioText === item.text && phraseAudioSpeed === selectedSpeed;
  if (audioMatchesPhrase) {
    await playPhraseAudio(button);
    return;
  }
  $("#coach-message").textContent = status.tts_ready ? "Готовлю фразу для прослушивания…" : "Загружаю и подготавливаю голос. Это может занять несколько минут…";
  try {
    const response = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Profile-ID": activeProfile?.id || "" },
      body: JSON.stringify({ text: item.text, speed: selectedSpeed }),
    });
    if (!response.ok) {
      const error = await response.json();
      throw new Error(`${error.error || "Не удалось озвучить фразу."}${error.detail ? ` ${error.detail}` : ""}`);
    }
    const audio = new Blob([await response.arrayBuffer()], { type: "audio/wav" });
    if (phraseAudioUrl) URL.revokeObjectURL(phraseAudioUrl);
    phraseAudioUrl = URL.createObjectURL(audio);
    phraseAudioText = item.text;
    phraseAudioSpeed = selectedSpeed;
    await playPhraseAudio(button);
  } catch (error) {
    button.disabled = false;
    $("#coach-message").textContent = error.message;
    showToast(error.message);
    sendClientError("speak_phrase", "Не удалось подготовить аудио фразы.", error.stack);
  }
}

let phraseAudioText = null;
let phraseAudioSpeed = null;
function playPhraseAudio(button = $("#listen-button"), source = phraseAudioUrl) {
  phrasePlayer = new Audio(source);
  if (practiceMode === "real") phrasePlayer.playbackRate = selectedSpeed;
  phrasePlayer.onplay = () => {
    $("#phrase-card").classList.add("listening");
    $("#coach-message").textContent = "Слушай связную речь целиком. Не пытайся переводить каждое слово.";
  };
  return new Promise(resolve => {
    phrasePlayer.onended = () => {
      $("#phrase-card").classList.remove("listening");
      button.disabled = false;
      heardPhrase = true;
      $("#record-button").disabled = !status?.ok || recordingProcessing;
      if (!revealed) $("#coach-message").textContent = "Теперь попробуй повторить фразу. Текст пока скрыт.";
      resolve();
    };
    phrasePlayer.onerror = () => {
      $("#phrase-card").classList.remove("listening");
      button.disabled = false;
      $("#coach-message").textContent = "Не удалось воспроизвести звук.";
      resolve();
    };
    phrasePlayer.play().catch(error => {
      button.disabled = false;
      $("#coach-message").textContent = error.message || "Не удалось воспроизвести звук.";
      resolve();
    });
  });
}

function setRecordingUI(active) {
  $("#recording-meter").hidden = !active;
  $("#listen-button").disabled = active;
  $("#reveal-button").disabled = active || recordingProcessing || failedAttempts < REVEAL_AFTER_FAILURES;
  $("#next-button").disabled = active || recordingProcessing;
  $("#previous-button").disabled = active || recordingProcessing;
  $("#record-button").classList.toggle("recording", active);
  $("#record-button").disabled = active ? false : (!status?.ok || !heardPhrase || recordingProcessing);
  $("#record-button").innerHTML = active
    ? '<span class="mic-icon">■</span> Остановить запись'
    : recordingProcessing ? '<span class="mic-icon">●</span> Проверяю запись…' : '<span class="mic-icon">●</span> Записать повтор';
}

async function beginRecording() {
  if (mediaRecorder?.state === "recording") {
    stopRecording();
    return;
  }
  if (recordingProcessing) return;
  if (!heardPhrase) {
    showToast("Сначала прослушай фразу.");
    return;
  }
  if (!status?.ok) {
    showToast("Движок распознавания не установлен. См. инструкцию README.");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    showToast("Браузер не поддерживает запись микрофона.");
    return;
  }
  try {
    if (phrasePlayer) {
      phrasePlayer.pause();
      phrasePlayer = null;
      $("#phrase-card").classList.remove("listening");
    }
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const preferred = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type));
    mediaRecorder = new MediaRecorder(mediaStream, preferred ? { mimeType: preferred } : undefined);
    recordedChunks = [];
    mediaRecorder.ondataavailable = event => { if (event.data.size) recordedChunks.push(event.data); };
    mediaRecorder.onstop = processRecording;
    mediaRecorder.onerror = () => showToast("Запись прервалась. Проверь доступ к микрофону.");
    mediaRecorder.start(250);
    recordingStarted = Date.now();
    setRecordingUI(true);
    recordingTimer = setInterval(updateRecordingClock, 250);
    updateRecordingClock();
    $("#coach-message").textContent = "Говори естественно. Нажми эту же кнопку, чтобы остановиться.";
  } catch (error) {
    const message = error?.name === "NotAllowedError" ? "Разреши доступ к микрофону в браузере." : "Не удалось включить микрофон. Проверь устройство и настройки браузера.";
    showToast(message);
  }
}

function updateRecordingClock() {
  const seconds = Math.floor((Date.now() - recordingStarted) / 1000);
  $("#recording-timer").textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  if (seconds >= 25) stopRecording();
}

function stopRecording() {
  if (!mediaRecorder || mediaRecorder.state !== "recording") return;
  recordingProcessing = true;
  mediaRecorder.stop();
  if (mediaStream) mediaStream.getTracks().forEach(track => track.stop());
  mediaStream = null;
  clearInterval(recordingTimer);
  setRecordingUI(false);
  $("#record-button").disabled = true;
  $("#coach-message").textContent = "Проверяю запись…";
}

async function processRecording() {
  const blob = new Blob(recordedChunks, { type: mediaRecorder?.mimeType || "audio/webm" });
  if (!blob.size) {
    recordingProcessing = false;
    setRecordingUI(false);
    showToast("Запись получилась пустой. Попробуй ещё раз.");
    return;
  }
  $("#record-button").disabled = true;
  $("#listen-button").disabled = true;
  try {
    const response = await fetch("/api/transcribe", {
      method: "POST",
      headers: { "Content-Type": blob.type || "application/octet-stream", "X-Profile-ID": activeProfile?.id || "" },
      body: blob,
    });
    const result = await response.json();
    if (!response.ok) {
      const detail = result.detail ? ` ${result.detail}` : "";
      throw new Error(`${result.error || "Ошибка распознавания."}${detail}`);
    }
    const phraseCorrect = showResult(result.text || "", result.model);
    if (!phraseCorrect) await speakPhrase();
  } catch (error) {
    $("#reveal-button").disabled = failedAttempts < REVEAL_AFTER_FAILURES;
    $("#coach-message").textContent = error.message || "Ошибка распознавания.";
    showToast(error.message || "Не удалось распознать речь.");
    sendClientError("transcribe_request", error.message, error.stack);
  } finally {
    recordingProcessing = false;
    $("#record-button").disabled = !status?.ok || !heardPhrase;
    $("#listen-button").disabled = false;
    $("#recording-meter").hidden = true;
    $("#next-button").disabled = false;
    $("#previous-button").disabled = false;
    await checkEngine();
  }
}

function alignWords(reference, heard) {
  const a = reference.map(normalized), b = heard.map(normalized);
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  const states = Array(a.length).fill("missing"), extras = [];
  let i = a.length, j = b.length;
  while (i || j) {
    if (i && j && a[i - 1] === b[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
      states[i - 1] = "correct"; i--; j--;
    } else if (i && j && dp[i][j] === dp[i - 1][j - 1] + 1) {
      states[i - 1] = "missing"; i--; j--;
    } else if (j && (!i || dp[i][j] === dp[i][j - 1] + 1)) {
      extras.unshift(heard[j - 1]); j--;
    } else {
      i--;
    }
  }
  return { states, extras };
}

function showResult(text, modelName) {
  const currentPhrase = phrase();
  const expected = tokens(currentPhrase.text), heard = tokens(text);
  const aligned = alignWords(expected, heard);
  const correct = aligned.states.filter(state => state === "correct").length;
  const percent = expected.length ? Math.round((correct / expected.length) * 100) : 0;
  aligned.states.forEach((state, index) => {
    if (state === "correct") learnedWords.add(index);
  });
  const phraseCorrect = aligned.states.every(state => state === "correct") && aligned.extras.length === 0;
  if (!phraseCorrect) failedAttempts += 1;
  const target = $("#result-words");
  target.replaceChildren(...expected.map((word, index) => {
    const chip = document.createElement("span");
    const visible = phraseCorrect || learnedWords.has(index);
    chip.className = visible ? "word-chip correct" : "word-chip masked";
    chip.textContent = visible ? word : "····";
    if (!visible) chip.setAttribute("aria-label", "Скрытое слово");
    return chip;
  }));
  $("#result-title").textContent = phraseCorrect ? "ФРАЗА СОБРАНА" : "ЕСТЬ ЧТО РАЗОБРАТЬ";
  $("#result-score").textContent = `${correct} / ${expected.length} СЛОВ · ${percent}%`;
  $("#heard-text").textContent = phraseCorrect
    ? "Отлично — вся фраза распознана правильно."
    : failedAttempts < REVEAL_AFTER_FAILURES
      ? `${correct} слов распознано верно. Неудачная попытка ${failedAttempts} из ${REVEAL_AFTER_FAILURES}; несовпавшие слова останутся скрытыми.`
      : `${correct} слов распознано верно. Пять неудачных попыток — теперь можно открыть полный текст.`;
  $("#result-panel").hidden = false;
  $("#coach-message").textContent = phraseCorrect
    ? "Фраза получилась. Переходи к следующей или повтори её ещё раз."
    : "Зелёные слова совпали. Остальные пока скрыты — попробуй фразу ещё раз.";
  $("#reveal-button").disabled = failedAttempts < REVEAL_AFTER_FAILURES;
  $("#next-button").hidden = !phraseCorrect;
  $("#next-button").disabled = !phraseCorrect || recordingProcessing;
  $("#word-display").replaceChildren(...expected.map((word, index) => {
    const chip = document.createElement("span");
    const visible = phraseCorrect || learnedWords.has(index);
    chip.className = visible ? "word-chip correct" : "word-chip masked";
    chip.textContent = visible ? word : "····";
    if (!visible) chip.setAttribute("aria-label", "Скрытое слово");
    return chip;
  }));
  if (phraseCorrect) revealed = true;
  if (phraseCorrect) phraseSolved = true;
  placeNextButton(phraseSolved);
  incrementProgress(currentPhrase, phraseCorrect, percent);
  reviewPhrasePassed = reviewMode && phraseCorrect;
  return phraseCorrect;
}

function incrementProgress(item, correct, percent) {
  const today = localDateKey();
  const unique = activeProfile.dailyUnique[today] || (activeProfile.dailyUnique[today] = []);
  const phraseKey = statKey(practiceMode, item);
  if (!unique.includes(phraseKey)) unique.push(phraseKey);
  const stats = activeProfile.stats;
  const stat = stats[phraseKey] || (stats[phraseKey] = {
    phraseId: item.id, attempts: 0, correctAttempts: 0, wrongAttempts: 0,
    bestPercent: 0, intervalDays: 0, nextReviewAt: null,
  });
  stat.attempts += 1;
  stat.bestPercent = Math.max(stat.bestPercent, percent);
  stat.lastAttemptAt = Date.now();
  if (correct) {
    stat.correctAttempts += 1;
    if (stat.wrongAttempts > 0) {
      stat.intervalDays = Math.min(30, Math.max(1, stat.intervalDays * 2));
      stat.nextReviewAt = Date.now() + stat.intervalDays * 24 * 60 * 60 * 1000;
    }
  } else {
    stat.wrongAttempts += 1;
    stat.intervalDays = 0;
    stat.nextReviewAt = Date.now();
  }
  saveProfile();
  sendProfileLog("phrase_attempt", {
    phrase_id: item.id, level: selectedLevel, mode: practiceMode,
    correct, percent, attempt: stat.attempts,
  });
  const reviewKey = `${activeProfile.id}:${practiceMode}:${selectedLevel}:${selectedTopic}:${selectedSkill}:true`;
  if (correct) phraseOrders.delete(reviewKey);
  renderProgress();
  renderReviewButton();
}

function renderProgress() {
  const today = localDateKey();
  const count = Math.max(activeProfile.dailyUnique[today]?.length || 0, activeProfile.legacyDailyCount[today] || 0);
  const stats = Object.values(profileStats());
  const uniqueCount = new Set(stats.map(item => item.phraseId).filter(Boolean)).size;
  const attempts = stats.reduce((total, item) => total + (item.attempts || 0), 0);
  const correct = stats.reduce((total, item) => total + (item.correctAttempts || 0), 0);
  const accuracy = attempts ? Math.round(correct / attempts * 100) : 0;
  $("#session-date").textContent = new Date().toLocaleDateString("ru-RU", { day: "2-digit", month: "short" }).toUpperCase().replace(".", "");
  $("#session-count").innerHTML = `${count} <small>фраз${count % 10 === 1 && count % 100 !== 11 ? "а" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "ы" : ""}</small>`;
  $("#session-bar").style.width = `${Math.min(100, count * 20)}%`;
  $("#unique-count").textContent = String(uniqueCount);
  $("#accuracy-count").textContent = `${accuracy}%`;
  renderReviewButton();
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function resetPhrase() {
  if (phrasePlayer) {
    phrasePlayer.pause();
    phrasePlayer = null;
  }
  if (phraseAudioUrl) {
    URL.revokeObjectURL(phraseAudioUrl);
    phraseAudioUrl = null;
  }
  if (mediaRecorder?.state === "recording") {
    mediaRecorder.onstop = null;
    mediaRecorder.stop();
    recordedChunks = [];
    clearInterval(recordingTimer);
    $("#recording-meter").hidden = true;
  }
  if (mediaStream) mediaStream.getTracks().forEach(track => track.stop());
}

function addCustomPhrase() {
  if (practiceMode !== "ai") return;
  const title = $("#custom-title").value.trim() || "Моя фраза";
  const text = $("#custom-text").value.trim();
  if (tokens(text).length < 3) {
    showToast("Добавь фразу хотя бы из трёх английских слов.");
    return;
  }
  const item = { id: `custom-${Date.now()}`, level: "CUSTOM", title, text, topic: "everyday", skills: ["general"] };
  const items = customPhrases();
  items.push(item);
  activeProfile.custom = items;
  catalog.push(item);
  phraseOrders.clear();
  selectedLevel = "CUSTOM";
  selectedTopic = "all";
  selectedSkill = "all";
  phraseIndex = 0;
  saveProfile();
  sendProfileLog("custom_phrase_added", { phrase_id: item.id });
  $("#phrase-dialog").close();
  $("#custom-title").value = "";
  $("#custom-text").value = "";
  resetPhrase();
  renderLevels();
  renderFilters();
  renderPhrase();
  showToast("Фраза сохранена в этом браузере.");
}

function changePhrase(delta) {
  resetPhrase();
  const count = activePhrases().length;
  if (!count) {
    if (reviewMode) {
      reviewMode = false;
      phraseOrders.clear();
      phraseIndex = 0;
      renderPhrase();
    }
    return;
  }
  if (reviewMode && reviewPhrasePassed) {
    phraseIndex = delta > 0 ? Math.min(phraseIndex, count - 1) : Math.max(0, phraseIndex - 1);
    reviewPhrasePassed = false;
  } else {
    phraseIndex = (phraseIndex + delta + count) % count;
  }
  renderPhrase();
}

function setupEvents() {
  setupProfileTourEvents();
  $("#mode-ai").addEventListener("click", () => changePracticeMode("ai"));
  $("#mode-real").addEventListener("click", () => changePracticeMode("real"));
  $("#listen-button").addEventListener("click", speakPhrase);
  $("#record-button").addEventListener("click", beginRecording);
  $("#reveal-button").addEventListener("click", revealPhrase);
  $("#next-button").addEventListener("click", () => changePhrase(1));
  $("#previous-button").addEventListener("click", () => changePhrase(-1));
  $("#add-phrase").addEventListener("click", () => $("#phrase-dialog").showModal());
  $("#save-custom").addEventListener("click", addCustomPhrase);
  document.querySelectorAll("[data-speed]").forEach(button => button.addEventListener("click", () => {
    selectedSpeed = Number(button.dataset.speed);
    document.querySelectorAll("[data-speed]").forEach(item => item.classList.toggle("selected", item === button));
  }));
  $("#profile-select").addEventListener("change", event => switchProfile(event.target.value));
  $("#replay-profile-tour").addEventListener("click", () => startProfileTour(true));
  $("#add-profile").addEventListener("click", () => openProfileDialog(false));
  $("#profile-dialog").addEventListener("cancel", event => {
    if (!activeProfile) event.preventDefault();
  });
  $("#save-profile").addEventListener("click", () => createProfile($("#profile-name").value));
  $("#profile-name").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); createProfile(event.currentTarget.value); }
  });
  $("#topic-filter").addEventListener("change", event => {
    selectedTopic = event.target.value;
    phraseIndex = 0;
    phraseOrders.clear();
    saveProfile();
    sendProfileLog("settings_changed", { topic: selectedTopic });
    renderPhrase();
  });
  $("#skill-filter").addEventListener("change", event => {
    selectedSkill = event.target.value;
    phraseIndex = 0;
    phraseOrders.clear();
    saveProfile();
    sendProfileLog("settings_changed", { skill: selectedSkill });
    renderPhrase();
  });
  $("#review-button").addEventListener("click", () => {
    reviewMode = !reviewMode;
    phraseIndex = 0;
    phraseOrders.clear();
    if (reviewMode) sendProfileLog("review_opened", { due_count: reviewItems().length });
    renderPhrase();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && mediaRecorder?.state === "recording") stopRecording();
  });
  window.addEventListener("error", event => sendClientError("window.error", event.message, event.error?.stack));
  window.addEventListener("unhandledrejection", event => sendClientError("unhandledrejection", event.reason?.message || event.reason, event.reason?.stack));
}

function changePracticeMode(mode) {
  if (practiceMode === mode || recordingProcessing || mediaRecorder?.state === "recording") return;
  practiceMode = mode;
  reviewMode = false;
  activeProfile.mode = mode;
  phraseOrders.clear();
  selectedLevel = LEVELS.includes(selectedLevel) ? selectedLevel : "A1";
  renderFilters();
  saveProfile();
  sendProfileLog("settings_changed", { mode, level: selectedLevel });
  phraseIndex = 0;
  resetPhrase();
  $("#mode-ai").classList.toggle("selected", mode === "ai");
  $("#mode-real").classList.toggle("selected", mode === "real");
  $("#mode-ai").setAttribute("aria-pressed", String(mode === "ai"));
  $("#mode-real").setAttribute("aria-pressed", String(mode === "real"));
  renderLevels();
  renderPhrase();
}

async function init() {
  const hasProfile = initializeProfiles();
  setupEvents();
  renderProfiles();
  if (hasProfile) {
    renderFilters();
    renderProgress();
  }
  await checkEngine();
  try {
    builtInCatalog = await fetch("/api/phrases", { cache: "no-store" }).then(response => response.json());
    catalog = [...builtInCatalog, ...customPhrases()];
    realPhrases = await fetch("/api/real-phrases", { cache: "no-store" }).then(response => response.json());
    renderFilters();
    if (!activeProfile) {
      $("#lesson-title").textContent = "Создай профиль, чтобы начать";
      openProfileDialog(true);
      return;
    }
    $("#mode-ai").classList.toggle("selected", practiceMode === "ai");
    $("#mode-real").classList.toggle("selected", practiceMode === "real");
    $("#mode-ai").setAttribute("aria-pressed", String(practiceMode === "ai"));
    $("#mode-real").setAttribute("aria-pressed", String(practiceMode === "real"));
    renderLevels();
    renderPhrase();
    profiles.forEach(profile => sendProfileLog("profile_known", {}, profile));
    sendProfileLog("profile_activated", { level: selectedLevel, mode: practiceMode });
    try {
      if (localStorage.getItem(STORAGE.profileTourPending) === "1" && localStorage.getItem(STORAGE.profileTourSeen) !== "1") startProfileTour();
    } catch {}
  } catch {
    $("#lesson-title").textContent = "Не удалось загрузить фразы";
    showToast("Перезапусти приложение.");
    sendClientError("load_catalog", "Не удалось загрузить каталог фраз.");
  }
}

init();
