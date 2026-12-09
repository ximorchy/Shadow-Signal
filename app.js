const $ = (selector) => document.querySelector(selector);
const LEVELS = ["A1", "A2", "B1", "B2", "C1"];
const STORAGE = { progress: "shadow-signal.progress.v1", custom: "shadow-signal.custom.v1" };

let catalog = [];
let realPhrases = [];
let practiceMode = "ai";
let selectedLevel = "A1";
let phraseIndex = 0;
let phraseOrders = new Map();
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
let status = null;
let toastTimer = null;
let phraseAudioUrl = null;
let phrasePlayer = null;
let learnedWords = new Set();
let recordingProcessing = false;

function safeRead(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function customPhrases() { return safeRead(STORAGE.custom, []); }
function progressData() { return safeRead(STORAGE.progress, {}); }
function shuffled(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function activePhrases() {
  const key = `${practiceMode}:${selectedLevel}`;
  if (!phraseOrders.has(key)) {
    const source = practiceMode === "real" ? realPhrases : catalog;
    phraseOrders.set(key, shuffled(source.filter(item => item.level === selectedLevel)));
  }
  return phraseOrders.get(key);
}
function phrase() { return activePhrases()[phraseIndex] || activePhrases()[0]; }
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
      $("#record-button").disabled = false;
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
      phraseIndex = 0;
      resetPhrase();
      renderLevels();
      renderPhrase();
    });
    parent.append(button);
  });
}

function renderPhrase() {
  const item = phrase();
  if (!item) return;
  const words = tokens(item.text);
  $("#lesson-title").textContent = practiceMode === "real" ? "Real Speaker Recording" : item.title;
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
  $("#reveal-button").disabled = false;
  $("#coach-message").textContent = "Надень наушники, включи фразу и улови ритм речи.";
  $("#listen-button").disabled = false;
  $("#record-button").disabled = !status?.ok;
  $("#record-button").classList.remove("recording");
  $("#record-button").innerHTML = '<span class="mic-icon">●</span> Записать повтор';
  $("#listen-button").disabled = practiceMode === "ai" && !status?.tts_ok;
  $("#listen-button").innerHTML = practiceMode === "real"
    ? '<span class="play-icon">▶</span> Слушать запись'
    : '<span class="play-icon">▶</span> Слушать фразу';
  heardPhrase = false;
  revealed = false;
  failedAttempts = 0;
  learnedWords = new Set();
  if (phrasePlayer) phrasePlayer.pause();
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
      headers: { "Content-Type": "application/json" },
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
      $("#record-button").disabled = !status?.ok;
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
  $("#reveal-button").disabled = active || recordingProcessing;
  $("#next-button").disabled = active || recordingProcessing;
  $("#previous-button").disabled = active || recordingProcessing;
  $("#record-button").classList.toggle("recording", active);
  $("#record-button").disabled = active ? false : (!status?.ok || recordingProcessing);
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
      headers: { "Content-Type": blob.type || "application/octet-stream" },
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
  } finally {
    recordingProcessing = false;
    $("#record-button").disabled = !status?.ok;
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
  const expected = tokens(phrase().text), heard = tokens(text);
  const aligned = alignWords(expected, heard);
  const correct = aligned.states.filter(state => state === "correct").length;
  const percent = expected.length ? Math.round((correct / expected.length) * 100) : 0;
  aligned.states.forEach((state, index) => {
    if (state === "correct") learnedWords.add(index);
  });
  const phraseCorrect = aligned.states.every(state => state === "correct") && aligned.extras.length === 0;
  if (phraseCorrect) failedAttempts = 0;
  else failedAttempts += 1;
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
    : `${correct} слов распознано верно. ${failedAttempts < REVEAL_AFTER_FAILURES ? `Попытка ${failedAttempts} из ${REVEAL_AFTER_FAILURES}; текст откроется после пятой неудачи.` : "После пяти неудачных попыток можно посмотреть полный текст."}`;
  $("#result-panel").hidden = false;
  $("#coach-message").textContent = phraseCorrect
    ? "Фраза получилась. Переходи к следующей или повтори её ещё раз."
    : "Зелёные слова совпали. Остальные пока скрыты — попробуй фразу ещё раз.";
  $("#reveal-button").disabled = !phraseCorrect && failedAttempts < REVEAL_AFTER_FAILURES;
  $("#word-display").replaceChildren(...expected.map((word, index) => {
    const chip = document.createElement("span");
    const visible = phraseCorrect || learnedWords.has(index);
    chip.className = visible ? "word-chip correct" : "word-chip masked";
    chip.textContent = visible ? word : "····";
    if (!visible) chip.setAttribute("aria-label", "Скрытое слово");
    return chip;
  }));
  if (phraseCorrect) revealed = true;
  incrementProgress();
  return phraseCorrect;
}

function incrementProgress() {
  const today = new Date().toISOString().slice(0, 10);
  const data = progressData();
  if (!data[today]) data[today] = 0;
  data[today] += 1;
  try { localStorage.setItem(STORAGE.progress, JSON.stringify(data)); } catch {}
  renderProgress();
}

function renderProgress() {
  const today = new Date().toISOString().slice(0, 10);
  const count = progressData()[today] || 0;
  $("#session-date").textContent = new Date().toLocaleDateString("ru-RU", { day: "2-digit", month: "short" }).toUpperCase().replace(".", "");
  $("#session-count").innerHTML = `${count} <small>фраз${count % 10 === 1 && count % 100 !== 11 ? "а" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "ы" : ""}</small>`;
  $("#session-bar").style.width = `${Math.min(100, count * 20)}%`;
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
  const item = { id: `custom-${Date.now()}`, level: "CUSTOM", title, text };
  const items = customPhrases();
  items.push(item);
  try { localStorage.setItem(STORAGE.custom, JSON.stringify(items)); } catch { showToast("Не удалось сохранить фразу в браузере."); return; }
  catalog.push(item);
  const customKey = "ai:CUSTOM";
  const customOrder = phraseOrders.get(customKey) || [];
  phraseOrders.set(customKey, [...customOrder, item]);
  selectedLevel = "CUSTOM";
  phraseIndex = phraseOrders.get(customKey).length - 1;
  $("#phrase-dialog").close();
  $("#custom-title").value = "";
  $("#custom-text").value = "";
  resetPhrase();
  renderLevels();
  renderPhrase();
  showToast("Фраза сохранена в этом браузере.");
}

function changePhrase(delta) {
  resetPhrase();
  const count = activePhrases().length;
  phraseIndex = (phraseIndex + delta + count) % count;
  renderPhrase();
}

function setupEvents() {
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
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && mediaRecorder?.state === "recording") stopRecording();
  });
}

function changePracticeMode(mode) {
  if (practiceMode === mode || recordingProcessing || mediaRecorder?.state === "recording") return;
  practiceMode = mode;
  selectedLevel = LEVELS.includes(selectedLevel) ? selectedLevel : "A1";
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
  setupEvents();
  renderProgress();
  await checkEngine();
  try {
    catalog = await fetch("/api/phrases", { cache: "no-store" }).then(response => response.json());
    catalog = [...catalog, ...customPhrases()];
    realPhrases = await fetch("/api/real-phrases", { cache: "no-store" }).then(response => response.json());
    renderLevels();
    renderPhrase();
  } catch {
    $("#lesson-title").textContent = "Не удалось загрузить фразы";
    showToast("Перезапусти приложение.");
  }
}

init();
