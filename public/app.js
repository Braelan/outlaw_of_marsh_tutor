const appState = {
  chapters: [],
  activeChapter: null,
  chapterContent: null,
  chapterTranslations: new Map(),
  sentenceTranslations: new Map(),
  pendingSummaryIndexes: new Set(),
  vocabulary: [],
  wordGlosses: new Map(),
  missingGlosses: new Set(),
  bookInfo: null,
  pdfPage: 1,
  settings: loadJson("wm-settings", {
    showPinyin: true,
    showEnglish: false,
    showGloss: false,
    showHover: true,
    narrationMode: "zh",
    narrationRate: 0.9
  }),
  bookmark: loadJson("wm-bookmark", null),
  audio: loadJson("wm-audio", {
    chapterSlug: null,
    sentenceIndex: 0,
    status: "idle"
  }),
  speech: {
    sentences: [],
    index: 0,
    activeUtterance: null,
    stopped: false,
    activeSentenceIndex: -1,
    activeCharIndex: -1,
    activeParagraphIndex: -1,
    charTimer: null,
    charTimerStartedAt: 0,
    sentenceDurationMs: 0
  },
  paragraphObserver: null,
  glossQueue: new Set(),
  glossFlushTimer: null,
  summaryQueue: new Set(),
  summaryFlushTimer: null
};

const elements = {
  chapterList: document.querySelector("#chapter-list"),
  chapterTitle: document.querySelector("#chapter-title"),
  chapterMeta: document.querySelector("#chapter-meta"),
  loadingState: document.querySelector("#loading-state"),
  storyContent: document.querySelector("#story-content"),
  vocabSection: document.querySelector("#vocab-section"),
  vocabGrid: document.querySelector("#vocab-grid"),
  togglePinyin: document.querySelector("#toggle-pinyin"),
  toggleEnglish: document.querySelector("#toggle-english"),
  toggleGloss: document.querySelector("#toggle-gloss"),
  toggleHover: document.querySelector("#toggle-hover"),
  saveBookmark: document.querySelector("#save-bookmark"),
  resumeBookmark: document.querySelector("#resume-bookmark"),
  audioPrevChapter: document.querySelector("#audio-prev-chapter"),
  audioPlay: document.querySelector("#audio-play"),
  audioPause: document.querySelector("#audio-pause"),
  audioStop: document.querySelector("#audio-stop"),
  audioNextChapter: document.querySelector("#audio-next-chapter"),
  audioMode: document.querySelector("#audio-mode"),
  audioRate: document.querySelector("#audio-rate"),
  audioRateLabel: document.querySelector("#audio-rate-label"),
  audioStatus: document.querySelector("#audio-status"),
  pdfFrame: document.querySelector("#pdf-frame"),
  pdfPrev: document.querySelector("#pdf-prev"),
  pdfNext: document.querySelector("#pdf-next"),
  pdfPageLabel: document.querySelector("#pdf-page-label"),
  paragraphTemplate: document.querySelector("#paragraph-template")
};

const segmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;
let db = null;

elements.togglePinyin.checked = appState.settings.showPinyin;
elements.toggleEnglish.checked = appState.settings.showEnglish;
elements.toggleGloss.checked = appState.settings.showGloss;
elements.toggleHover.checked = appState.settings.showHover;
elements.audioMode.value = appState.settings.narrationMode;
elements.audioRate.value = String(appState.settings.narrationRate);
elements.audioRateLabel.textContent = formatNarrationRate(appState.settings.narrationRate);

init().catch((error) => {
  elements.loadingState.textContent = `Failed to initialize reader: ${error.message}`;
});

async function init() {
  bindEvents();
  await openDb();
  const [bookInfo, chapters] = await Promise.all([fetchJson("/api/book-info"), fetchJson("/api/chapters")]);
  appState.bookInfo = bookInfo;
  appState.chapters = chapters.chapters;

  renderChapterList();
  updatePdfFrame();

  const initialChapter =
    appState.chapters.find((chapter) => chapter.slug === appState.bookmark?.chapterSlug) ||
    appState.chapters[0];

  await loadChapter(initialChapter.slug);
  updateAudioStatus();
}

function bindEvents() {
  elements.togglePinyin.addEventListener("change", () => {
    appState.settings.showPinyin = elements.togglePinyin.checked;
    persistJson("wm-settings", appState.settings);
    renderChapterContent();
  });

  elements.toggleEnglish.addEventListener("change", async () => {
    appState.settings.showEnglish = elements.toggleEnglish.checked;
    persistJson("wm-settings", appState.settings);
    if (appState.settings.showEnglish) {
      scheduleVisibleSummaryLoad();
    }
    renderChapterContent();
  });

  elements.toggleGloss.addEventListener("change", async () => {
    appState.settings.showGloss = elements.toggleGloss.checked;
    persistJson("wm-settings", appState.settings);
    if (appState.settings.showGloss) scheduleVisibleGlossLoad();
    renderChapterContent();
  });

  elements.toggleHover.addEventListener("change", async () => {
    appState.settings.showHover = elements.toggleHover.checked;
    persistJson("wm-settings", appState.settings);
    if (appState.settings.showHover) scheduleVisibleGlossLoad();
    renderChapterContent();
  });

  elements.saveBookmark.addEventListener("click", () => {
    saveBookmark();
  });

  elements.resumeBookmark.addEventListener("click", async () => {
    if (!appState.bookmark) return;
    appState.pdfPage = appState.bookmark.pdfPage || 1;
    updatePdfFrame();
    await loadChapter(appState.bookmark.chapterSlug);
  });

  elements.audioPlay.addEventListener("click", startNarration);
  elements.audioPause.addEventListener("click", pauseNarration);
  elements.audioStop.addEventListener("click", stopNarration);
  elements.audioPrevChapter.addEventListener("click", () => skipNarrationChapter(-1));
  elements.audioNextChapter.addEventListener("click", () => skipNarrationChapter(1));
  elements.audioMode.addEventListener("change", () => {
    appState.settings.narrationMode = elements.audioMode.value;
    persistJson("wm-settings", appState.settings);
  });
  elements.audioRate.addEventListener("input", () => {
    appState.settings.narrationRate = Number(elements.audioRate.value);
    elements.audioRateLabel.textContent = formatNarrationRate(appState.settings.narrationRate);
    persistJson("wm-settings", appState.settings);
  });

  elements.pdfPrev.addEventListener("click", () => {
    appState.pdfPage = Math.max(1, appState.pdfPage - 1);
    updatePdfFrame();
    saveBookmark();
  });

  elements.pdfNext.addEventListener("click", () => {
    appState.pdfPage += 1;
    updatePdfFrame();
    saveBookmark();
  });

  window.addEventListener("beforeunload", () => {
    persistAudioState();
  });

  window.addEventListener("scroll", () => {
    scheduleVisibleGlossLoad();
  });

  window.addEventListener("resize", () => {
    scheduleVisibleGlossLoad();
  });
}

async function loadChapter(slug) {
  if (!slug) return;

  stopNarration(true);
  elements.loadingState.hidden = false;
  elements.storyContent.hidden = true;
  elements.vocabSection.hidden = true;

  const cachedChapter = await dbGet("chapters", slug);
  const chapter = cachedChapter || (await fetchJson(`/api/chapter?slug=${encodeURIComponent(slug)}`));
  if (!cachedChapter) {
    await dbPut("chapters", chapter);
  }

  appState.activeChapter = appState.chapters.find((entry) => entry.slug === slug) || chapter;
  appState.chapterContent = chapter;
  appState.missingGlosses = new Set();
  appState.pendingSummaryIndexes = new Set();
  appState.glossQueue = new Set();
  appState.summaryQueue = new Set();
  if (appState.glossFlushTimer) {
    clearTimeout(appState.glossFlushTimer);
    appState.glossFlushTimer = null;
  }
  if (appState.summaryFlushTimer) {
    clearTimeout(appState.summaryFlushTimer);
    appState.summaryFlushTimer = null;
  }
  elements.chapterTitle.textContent = chapter.title;
  elements.chapterMeta.textContent = `${chapter.paragraphs.length} reading sections`;
  renderChapterList();
  renderChapterContent();
  elements.loadingState.hidden = true;
  elements.storyContent.hidden = false;

  if (!appState.bookmark || appState.bookmark.chapterSlug !== slug) {
    saveBookmark();
  }

  await loadTranslationCache();
  await loadSentenceTranslationCache();

  await loadGlossCache();
  setupParagraphObserver();
  scheduleVisibleGlossLoad();
  scheduleVisibleSummaryLoad();

  ensureVocabulary()
    .then(() => renderVocabulary())
    .catch(() => {
      appState.vocabulary = [];
      renderVocabulary();
    });
}

function renderChapterList() {
  elements.chapterList.innerHTML = "";

  for (const chapter of appState.chapters) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chapter-button";
    if (chapter.slug === appState.activeChapter?.slug) {
      button.classList.add("active");
    }
    button.innerHTML = `
      <span class="short-title">${chapter.shortTitle}</span>
      <span class="long-title">${chapter.title.replace(chapter.shortTitle, "").trim()}</span>
    `;
    button.addEventListener("click", async () => {
      appState.pdfPage = approximatePdfPage(chapter.index);
      updatePdfFrame();
      await loadChapter(chapter.slug);
    });
    elements.chapterList.appendChild(button);
  }
}

function renderChapterContent() {
  if (!appState.chapterContent) return;

  elements.storyContent.innerHTML = "";

  appState.chapterContent.paragraphs.forEach((paragraph, index) => {
    const fragment = elements.paragraphTemplate.content.cloneNode(true);
    const block = fragment.querySelector(".paragraph-block");
    block.dataset.index = String(index);
    block.addEventListener("click", () => {
      saveBookmark(index);
      renderChapterContent();
    });
    renderParagraphBlock(block, paragraph, index);
    elements.storyContent.appendChild(fragment);
  });

  renderVocabulary();
  restoreParagraphPosition();
  setupParagraphObserver();
  scheduleVisibleGlossLoad();
  scheduleVisibleSummaryLoad();
}

function renderParagraphBlock(block, paragraph, index) {
  const translation = block.querySelector(".translation");
  const hanziLine = block.querySelector(".hanzi-line");

  if (
    appState.bookmark?.chapterSlug === appState.chapterContent.slug &&
    appState.bookmark?.paragraphIndex === index
  ) {
    block.classList.add("bookmarked");
  } else {
    block.classList.remove("bookmarked");
  }

  const translatedText = appState.chapterTranslations.get(index);
  if (appState.settings.showEnglish && translatedText) {
    translation.hidden = false;
    translation.textContent = translatedText;
  } else {
    translation.hidden = true;
    translation.textContent = "";
  }

  hanziLine.innerHTML = "";
  hanziLine.appendChild(renderAnnotatedParagraph(paragraph, index));
}

function renderAnnotatedParagraph(paragraph, paragraphIndex) {
  const wrapper = document.createDocumentFragment();
  let offset = 0;
  for (const { segment } of segmentText(paragraph)) {
    if (!/[\u3400-\u9fff]/.test(segment)) {
      wrapper.append(document.createTextNode(segment));
      offset += segment.length;
      continue;
    }

    wrapper.appendChild(buildTokenNode(segment, paragraphIndex, offset));
    offset += segment.length;
  }
  return wrapper;
}

function buildTokenNode(segment, paragraphIndex, segmentOffset) {
  const gloss = appState.wordGlosses.get(segment) || "";
  const showPinyin = appState.settings.showPinyin;
  const showGloss = appState.settings.showGloss;
  const showHover = appState.settings.showHover && !!gloss;

  const group = document.createElement("span");
  group.className = "token-group";

  if (showHover) {
    group.classList.add("hover-enabled");
    group.dataset.tooltip = `${segment}: ${gloss}`;
  }

  const annotation = document.createElement("span");
  annotation.className = "token-annotation";

  if (showGloss) {
    const glossEl = document.createElement("span");
    glossEl.className = "token-gloss";
    glossEl.textContent = gloss || "...";
    annotation.appendChild(glossEl);
  }

  if (showPinyin) {
    const pinyinEl = document.createElement("span");
    pinyinEl.className = "token-pinyin";
    pinyinEl.textContent = toPinyin(segment);
    annotation.appendChild(pinyinEl);
  }

  if (showGloss || showPinyin) {
    group.appendChild(annotation);
  }

  const hanzi = document.createElement("span");
  hanzi.className = "token-hanzi";
  appendTokenCharacters(hanzi, segment, paragraphIndex, segmentOffset);
  group.appendChild(hanzi);

  return group;
}

function appendTokenCharacters(container, segment, paragraphIndex, segmentOffset) {
  for (let i = 0; i < segment.length; i += 1) {
    const char = segment[i];
    const span = document.createElement("span");
    span.textContent = char;
    if (isActiveCharacter(paragraphIndex, segmentOffset + i)) {
      span.className = "active-char";
    }
    container.appendChild(span);
  }
}

function renderVocabulary() {
  if (!appState.vocabulary.length) {
    elements.vocabSection.hidden = true;
    return;
  }

  elements.vocabGrid.innerHTML = "";
  for (const item of appState.vocabulary) {
    const card = document.createElement("article");
    card.className = "vocab-card";
    card.innerHTML = `
      <div class="hanzi">${item.word}</div>
      <div class="pinyin">${item.pinyin}</div>
      <div class="english">${item.english || "Translation loading…"}</div>
    `;
    elements.vocabGrid.appendChild(card);
  }
  elements.vocabSection.hidden = false;
}

async function ensureTranslations() {
  if (!appState.chapterContent) return;

  const indexes = [...appState.pendingSummaryIndexes];
  if (!indexes.length) return;

  const paragraphs = indexes.map((index) => appState.chapterContent.paragraphs[index]);
  const paragraphChunks = paragraphs.map(splitForTranslation);
  const flatChunks = paragraphChunks.flat();
  const chunkTranslations = await translateMany(flatChunks);

  let cursor = 0;
  for (let position = 0; position < indexes.length; position += 1) {
    const chunkCount = paragraphChunks[position].length;
    const joined = chunkTranslations.slice(cursor, cursor + chunkCount).filter(Boolean).join(" ");
    cursor += chunkCount;
    if (joined) {
      appState.chapterTranslations.set(indexes[position], joined);
    }
  }

  appState.pendingSummaryIndexes.clear();
  await saveTranslationCache();
}

async function loadTranslationCache() {
  if (!appState.chapterContent) return;
  const cached = await dbGet("translations", appState.chapterContent.slug);
  if (cached?.translations?.length) {
    appState.chapterTranslations = new Map(cached.translations.map((text, index) => [index, text]));
  } else {
    appState.chapterTranslations = new Map();
  }
}

async function saveTranslationCache() {
  if (!appState.chapterContent) return;
  const translations = [];
  for (let index = 0; index < appState.chapterContent.paragraphs.length; index += 1) {
    translations.push(appState.chapterTranslations.get(index) || "");
  }
  await dbPut("translations", { slug: appState.chapterContent.slug, translations });
}

async function loadSentenceTranslationCache() {
  if (!appState.chapterContent) return;
  const cached = await dbGet("sentenceTranslations", appState.chapterContent.slug);
  if (cached?.translations?.length) {
    appState.sentenceTranslations = new Map(cached.translations.map((text, index) => [index, text]));
  } else {
    appState.sentenceTranslations = new Map();
  }
}

async function saveSentenceTranslationCache() {
  if (!appState.chapterContent) return;
  const sentences = buildSentences(appState.chapterContent.paragraphs);
  const translations = sentences.map((_, index) => appState.sentenceTranslations.get(index) || "");
  await dbPut("sentenceTranslations", { slug: appState.chapterContent.slug, translations });
}

async function ensureSentenceTranslations(indexes) {
  if (!appState.chapterContent || !indexes?.length) return;

  const missingIndexes = indexes.filter((index) => !appState.sentenceTranslations.get(index));
  if (!missingIndexes.length) return;

  const sentences = buildSentences(appState.chapterContent.paragraphs);
  const texts = missingIndexes.map((index) => sentences[index]?.text || "").filter(Boolean);
  if (!texts.length) return;

  const translations = await translateMany(texts);
  let cursor = 0;
  for (const index of missingIndexes) {
    const sentence = sentences[index];
    if (!sentence?.text) continue;
    appState.sentenceTranslations.set(index, translations[cursor] || "");
    cursor += 1;
  }

  await saveSentenceTranslationCache();
}

async function ensureVocabulary() {
  if (!appState.chapterContent) return;

  const cached = await dbGet("vocab", appState.chapterContent.slug);
  if (cached?.items?.length) {
    appState.vocabulary = cached.items;
    return;
  }

  const counts = new Map();
  const blocked = new Set(["宋江", "梁山", "一个", "两个", "说道", "这里", "如今", "只见", "不是", "不知"]);

  for (const paragraph of appState.chapterContent.paragraphs) {
    for (const { segment, isWordLike } of segmentText(paragraph)) {
      const clean = segment.trim();
      if (!isWordLike) continue;
      if (!/^[\u3400-\u9fff]{2,4}$/.test(clean)) continue;
      if (blocked.has(clean)) continue;
      counts.set(clean, (counts.get(clean) || 0) + 1);
    }
  }

  const words = [...counts.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 12)
    .map(([word]) => word);

  const response = await fetchJson("/api/translate", {
    method: "POST",
    body: JSON.stringify({ texts: words })
  });

  appState.vocabulary = words.map((word, index) => ({
    word,
    pinyin: toPinyin(word),
    english: response.translations[index] || ""
  }));

  await dbPut("vocab", { slug: appState.chapterContent.slug, items: appState.vocabulary });
}

async function loadGlossCache() {
  if (!appState.chapterContent) return;

  const cached = await dbGet("wordGlosses", appState.chapterContent.slug);
  if (cached?.items?.length) {
    appState.wordGlosses = new Map(cached.items.map((item) => [item.word, item.english]));
  } else {
    appState.wordGlosses = new Map();
  }
}

async function ensureWordGlosses(words) {
  if (!appState.chapterContent || !words?.length) return;

  const missingTokens = words.filter(
    (word) => word && !appState.wordGlosses.has(word) && !appState.missingGlosses.has(word)
  );
  if (!missingTokens.length) return;

  const translations = await translateMany(missingTokens);
  for (let index = 0; index < missingTokens.length; index += 1) {
    const word = missingTokens[index];
    const english = normalizeGloss(translations[index]);
    if (english) {
      appState.wordGlosses.set(word, english);
      appState.missingGlosses.delete(word);
    } else {
      appState.missingGlosses.add(word);
    }
  }

  const items = [...appState.wordGlosses.entries()].map(([word, english]) => ({
    word,
    english
  }));
  await dbPut("wordGlosses", { slug: appState.chapterContent.slug, items });
}

async function startNarration() {
  if (!("speechSynthesis" in window) || !appState.chapterContent) {
    elements.audioStatus.textContent = "Speech synthesis is not available in this browser.";
    return;
  }

  if (speechSynthesis.paused) {
    speechSynthesis.resume();
    appState.audio.status = "playing";
    persistAudioState();
    updateAudioStatus();
    return;
  }

  speechSynthesis.cancel();
  appState.speech.stopped = false;
  appState.speech.sentences = buildSentences(appState.chapterContent.paragraphs);
  if (requiresEnglishNarration()) {
    const sentenceIndexes = appState.speech.sentences.map((_, index) => index);
    try {
      await ensureSentenceTranslations(sentenceIndexes);
    } catch {
      elements.audioStatus.textContent = "English narration is unavailable right now.";
      return;
    }
  }

  if (appState.audio.chapterSlug !== appState.chapterContent.slug) {
    appState.audio.sentenceIndex = 0;
  }

  appState.audio.chapterSlug = appState.chapterContent.slug;
  void speakFromIndex(appState.audio.sentenceIndex || 0);
}

async function speakFromIndex(index) {
  if (index >= appState.speech.sentences.length) {
    stopNarration();
    elements.audioStatus.textContent = "Narration finished for this chapter.";
    return;
  }

  const sentence = appState.speech.sentences[index];
  const segments = buildNarrationSegments(sentence, index);
  if (!segments.length) {
    appState.audio.sentenceIndex = index + 1;
    persistAudioState();
    void speakFromIndex(index + 1);
    return;
  }

  speakSegment(index, segments, 0);
}

function speakSegment(sentenceIndex, segments, segmentIndex) {
  const segment = segments[segmentIndex];
  if (!segment) {
    stopNarrationTimer();
    clearNarrationPosition();
    appState.audio.sentenceIndex = sentenceIndex + 1;
    persistAudioState();
    void speakFromIndex(sentenceIndex + 1);
    return;
  }

  const utterance = new SpeechSynthesisUtterance(segment.text);
  utterance.lang = segment.lang;
  utterance.rate = appState.settings.narrationRate;
  utterance.pitch = 1;
  applyVoicePreference(utterance, segment.lang);
  utterance.onstart = () => {
    appState.audio.chapterSlug = appState.chapterContent.slug;
    appState.audio.sentenceIndex = sentenceIndex;
    appState.audio.status = "playing";
    persistAudioState();
    if (segment.highlight) {
      setNarrationPosition(sentenceIndex, 0);
      startNarrationTimer(sentenceIndex, segment.text, utterance.rate);
    } else {
      stopNarrationTimer();
      clearNarrationPosition();
    }
    updateAudioStatus(segment.text);
  };
  utterance.onboundary = (event) => {
    if (segment.highlight && typeof event.charIndex === "number") {
      stopNarrationTimer();
      setNarrationPosition(sentenceIndex, event.charIndex);
    }
  };
  utterance.onend = () => {
    if (appState.speech.stopped) return;
    stopNarrationTimer();
    if (segment.highlight) {
      clearNarrationPosition();
    }
    speakSegment(sentenceIndex, segments, segmentIndex + 1);
  };
  utterance.onerror = () => {
    stopNarrationTimer();
    clearNarrationPosition();
    appState.audio.status = "idle";
    persistAudioState();
    updateAudioStatus();
  };

  appState.speech.activeUtterance = utterance;
  speechSynthesis.speak(utterance);
}

function pauseNarration() {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.pause();
  stopNarrationTimer();
  appState.audio.status = "paused";
  persistAudioState();
  updateAudioStatus();
}

async function skipNarrationChapter(direction) {
  if (!appState.activeChapter) return;

  const currentIndex = appState.chapters.findIndex((chapter) => chapter.slug === appState.activeChapter.slug);
  if (currentIndex < 0) return;

  const nextIndex = currentIndex + direction;
  if (nextIndex < 0 || nextIndex >= appState.chapters.length) {
    elements.audioStatus.textContent =
      direction > 0 ? "You are already at the last chapter." : "You are already at the first chapter.";
    return;
  }

  const nextChapter = appState.chapters[nextIndex];
  appState.audio.chapterSlug = nextChapter.slug;
  appState.audio.sentenceIndex = 0;
  appState.audio.status = "idle";
  persistAudioState();

  appState.pdfPage = approximatePdfPage(nextChapter.index);
  updatePdfFrame();
  await loadChapter(nextChapter.slug);
  startNarration();
}

function stopNarration(silent = false) {
  if ("speechSynthesis" in window) {
    appState.speech.stopped = true;
    speechSynthesis.cancel();
  }
  stopNarrationTimer();
  clearNarrationPosition();
  appState.audio.status = "idle";
  persistAudioState();
  if (!silent) updateAudioStatus();
}

function updateAudioStatus(currentSentence = "") {
  const saved = appState.audio;
  if (saved.status === "playing") {
    elements.audioStatus.textContent = currentSentence
      ? `Narrating (${describeNarrationMode()}): ${truncate(currentSentence, 48)}`
      : "Narration is playing.";
    return;
  }

  if (saved.status === "paused") {
    elements.audioStatus.textContent = `Narration paused at sentence ${saved.sentenceIndex + 1}.`;
    return;
  }

  if (saved.chapterSlug && saved.sentenceIndex > 0) {
    elements.audioStatus.textContent = `Saved audio progress at sentence ${saved.sentenceIndex + 1}.`;
    return;
  }

  elements.audioStatus.textContent = "Narration is idle.";
}

function requiresEnglishNarration() {
  return appState.settings.narrationMode === "en" || appState.settings.narrationMode === "en-zh";
}

function buildNarrationSegments(sentence, sentenceIndex) {
  const mode = appState.settings.narrationMode;
  const english = (appState.sentenceTranslations.get(sentenceIndex) || "").trim();
  const segments = [];

  if (mode === "en") {
    if (english) {
      segments.push({ text: english, lang: "en-US", highlight: false });
    }
    return segments;
  }

  if (mode === "en-zh" && english) {
    segments.push({ text: english, lang: "en-US", highlight: false });
  }

  segments.push({ text: sentence.text, lang: "zh-CN", highlight: true });
  return segments;
}

function describeNarrationMode() {
  if (appState.settings.narrationMode === "en") return "English";
  if (appState.settings.narrationMode === "en-zh") return "English then Chinese";
  return "Chinese";
}

function applyVoicePreference(utterance, lang) {
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((entry) => entry.lang === lang) || voices.find((entry) => entry.lang?.startsWith(lang.slice(0, 2)));
  if (voice) {
    utterance.voice = voice;
  }
}

function buildSentences(paragraphs) {
  const sentences = [];
  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
    const paragraph = paragraphs[paragraphIndex];
    const parts = paragraph.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [];
    let searchOffset = 0;
    for (const part of parts) {
      const text = part.trim();
      if (!text) continue;
      const start = paragraph.indexOf(text, searchOffset);
      const safeStart = start >= 0 ? start : searchOffset;
      const end = safeStart + text.length;
      searchOffset = end;
      sentences.push({ text, paragraphIndex, start: safeStart, end });
    }
  }
  return sentences;
}

function setNarrationPosition(sentenceIndex, charIndex) {
  const previousParagraphIndex = appState.speech.activeParagraphIndex;
  const sentence = appState.speech.sentences[sentenceIndex];
  if (!sentence) return;

  appState.speech.activeSentenceIndex = sentenceIndex;
  appState.speech.activeCharIndex = charIndex;
  appState.speech.activeParagraphIndex = sentence.paragraphIndex;
  refreshNarrationParagraph(previousParagraphIndex);
  refreshNarrationParagraph(sentence.paragraphIndex);
}

function startNarrationTimer(sentenceIndex, text, rate = 1) {
  stopNarrationTimer();

  const hanziChars = [...text].filter((char) => /[\u3400-\u9fff]/.test(char)).length;
  if (!hanziChars) return;

  const charsPerSecond = Math.max(2.5, 4.5 * rate);
  const durationMs = Math.max(900, (hanziChars / charsPerSecond) * 1000);

  appState.speech.charTimerStartedAt = performance.now();
  appState.speech.sentenceDurationMs = durationMs;

  appState.speech.charTimer = window.setInterval(() => {
    if (appState.audio.status !== "playing") return;

    const sentence = appState.speech.sentences[sentenceIndex];
    if (!sentence) {
      stopNarrationTimer();
      return;
    }

    const elapsed = performance.now() - appState.speech.charTimerStartedAt;
    const ratio = Math.min(0.999, elapsed / durationMs);
    const approxIndex = Math.floor(ratio * Math.max(1, sentence.text.length));
    setNarrationPosition(sentenceIndex, approxIndex);
  }, 70);
}

function stopNarrationTimer() {
  if (appState.speech.charTimer) {
    clearInterval(appState.speech.charTimer);
    appState.speech.charTimer = null;
  }
}

function clearNarrationPosition() {
  const previousParagraphIndex = appState.speech.activeParagraphIndex;
  appState.speech.activeSentenceIndex = -1;
  appState.speech.activeCharIndex = -1;
  appState.speech.activeParagraphIndex = -1;
  refreshNarrationParagraph(previousParagraphIndex);
}

function isActiveCharacter(paragraphIndex, paragraphCharIndex) {
  if (appState.speech.activeSentenceIndex < 0) return false;
  const sentence = appState.speech.sentences[appState.speech.activeSentenceIndex];
  if (!sentence || sentence.paragraphIndex !== paragraphIndex) return false;
  const activeParagraphCharIndex = sentence.start + appState.speech.activeCharIndex;
  return activeParagraphCharIndex === paragraphCharIndex;
}

function refreshNarrationParagraph(paragraphIndex) {
  if (paragraphIndex == null || paragraphIndex < 0) return;
  const block = elements.storyContent.querySelector(`.paragraph-block[data-index="${paragraphIndex}"]`);
  const paragraph = appState.chapterContent?.paragraphs?.[paragraphIndex];
  if (!block || !paragraph) return;
  renderParagraphBlock(block, paragraph, paragraphIndex);
}

function updatePdfFrame() {
  elements.pdfPageLabel.textContent = `Page ${appState.pdfPage}`;
  elements.pdfFrame.src = `/book.pdf#page=${appState.pdfPage}&view=FitH`;
}

function approximatePdfPage(chapterIndex) {
  return Math.max(1, Math.round(5 + chapterIndex * 2.45));
}

function saveBookmark(paragraphIndex = null) {
  const resolvedParagraphIndex =
    paragraphIndex ??
    (appState.bookmark?.chapterSlug === appState.activeChapter?.slug
      ? appState.bookmark?.paragraphIndex ?? 0
      : 0);
  const payload = {
    chapterSlug: appState.activeChapter?.slug || appState.bookmark?.chapterSlug || null,
    paragraphIndex: resolvedParagraphIndex,
    pdfPage: appState.pdfPage,
    savedAt: new Date().toISOString()
  };
  appState.bookmark = payload;
  persistJson("wm-bookmark", payload);
}

function persistAudioState() {
  persistJson("wm-audio", appState.audio);
}

function setupParagraphObserver() {
  if (appState.paragraphObserver) {
    appState.paragraphObserver.disconnect();
  }

  if (typeof IntersectionObserver === "undefined" || !appState.chapterContent) {
    return;
  }

  appState.paragraphObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const index = Number(entry.target.dataset.index);
        if (appState.settings.showGloss || appState.settings.showHover) {
          queueParagraphGlosses(index);
        }
        if (appState.settings.showEnglish) {
          queueParagraphSummary(index);
        }
      }
    },
    {
      root: null,
      rootMargin: "300px 0px 300px 0px",
      threshold: 0.01
    }
  );

  for (const block of elements.storyContent.querySelectorAll(".paragraph-block")) {
    appState.paragraphObserver.observe(block);
  }
}

function scheduleVisibleGlossLoad() {
  if (!(appState.settings.showGloss || appState.settings.showHover)) return;
  for (const block of elements.storyContent.querySelectorAll(".paragraph-block")) {
    const rect = block.getBoundingClientRect();
    if (rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
      queueParagraphGlosses(Number(block.dataset.index));
    }
  }
}

function scheduleVisibleSummaryLoad() {
  if (!appState.settings.showEnglish || !appState.chapterContent) return;
  for (const block of elements.storyContent.querySelectorAll(".paragraph-block")) {
    const rect = block.getBoundingClientRect();
    if (rect.bottom >= -200 && rect.top <= window.innerHeight + 200) {
      queueParagraphSummary(Number(block.dataset.index));
    }
  }
}

function queueParagraphGlosses(index) {
  const paragraph = appState.chapterContent?.paragraphs?.[index];
  if (!paragraph) return;

  for (const token of collectGlossTokens([paragraph])) {
    if (!appState.wordGlosses.has(token) && !appState.missingGlosses.has(token)) {
      appState.glossQueue.add(token);
    }
  }

  if (!appState.glossQueue.size || appState.glossFlushTimer) return;
  appState.glossFlushTimer = setTimeout(flushGlossQueue, 120);
}

function queueParagraphSummary(index) {
  if (appState.chapterTranslations.has(index) || appState.pendingSummaryIndexes.has(index)) return;
  appState.pendingSummaryIndexes.add(index);
  appState.summaryQueue.add(index);
  if (appState.summaryFlushTimer) return;
  appState.summaryFlushTimer = setTimeout(flushSummaryQueue, 120);
}

async function flushGlossQueue() {
  const words = [...appState.glossQueue].slice(0, 40);
  appState.glossQueue = new Set([...appState.glossQueue].slice(words.length));
  appState.glossFlushTimer = null;

  if (!words.length) return;

  try {
    await ensureWordGlosses(words);
    refreshVisibleParagraphs();
  } catch {
    elements.chapterMeta.textContent = `${appState.chapterContent?.paragraphs?.length || 0} reading sections · Word gloss unavailable`;
  }

  if (appState.glossQueue.size) {
    appState.glossFlushTimer = setTimeout(flushGlossQueue, 120);
  }
}

async function flushSummaryQueue() {
  const indexes = [...appState.summaryQueue].slice(0, 8);
  appState.summaryQueue = new Set([...appState.summaryQueue].slice(indexes.length));
  appState.summaryFlushTimer = null;

  if (!indexes.length) return;

  appState.pendingSummaryIndexes = new Set(indexes);

  try {
    await ensureTranslations();
    refreshVisibleParagraphs();
  } catch {
    for (const index of indexes) {
      appState.pendingSummaryIndexes.delete(index);
    }
    elements.chapterMeta.textContent = `${appState.chapterContent?.paragraphs?.length || 0} reading sections · English unavailable`;
  }

  if (appState.summaryQueue.size) {
    appState.summaryFlushTimer = setTimeout(flushSummaryQueue, 120);
  }
}

function refreshVisibleParagraphs() {
  for (const block of elements.storyContent.querySelectorAll(".paragraph-block")) {
    const rect = block.getBoundingClientRect();
    if (rect.bottom < -150 || rect.top > window.innerHeight + 150) continue;
    const index = Number(block.dataset.index);
    const paragraph = appState.chapterContent?.paragraphs?.[index];
    if (!paragraph) continue;
    renderParagraphBlock(block, paragraph, index);
  }
}

function restoreParagraphPosition() {
  if (
    !appState.bookmark ||
    appState.bookmark.chapterSlug !== appState.chapterContent?.slug ||
    typeof appState.bookmark.paragraphIndex !== "number"
  ) {
    return;
  }

  const target = elements.storyContent.querySelector(
    `.paragraph-block[data-index="${appState.bookmark.paragraphIndex}"]`
  );
  if (target) {
    target.scrollIntoView({ block: "center" });
  }
}

function toPinyin(text) {
  if (!window.pinyinPro?.pinyin) return "";
  return window.pinyinPro.pinyin(text, { toneType: "mark", type: "array" }).join(" ");
}

async function translateMany(texts) {
  const output = [];
  for (let index = 0; index < texts.length; index += 32) {
    const batch = texts.slice(index, index + 32);
    try {
      const response = await fetchJson("/api/translate", {
        method: "POST",
        body: JSON.stringify({ texts: batch })
      });
      output.push(...response.translations);
    } catch {
      output.push(...batch.map(() => ""));
    }
  }
  return output;
}

function splitForTranslation(paragraph) {
  if (paragraph.length <= 260) {
    return [paragraph];
  }

  const parts = paragraph
    .split(/(?<=[。！？!?；;])/)
    .map((part) => part.trim())
    .filter(Boolean);

  const chunks = [];
  let current = "";

  for (const part of parts) {
    if (!current) {
      current = part;
      continue;
    }

    if ((current + part).length > 260) {
      chunks.push(current);
      current = part;
    } else {
      current += part;
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length ? chunks : [paragraph];
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      "Content-Type": "application/json"
    },
    ...options
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `Request failed with ${response.status}`);
  }
  return response.json();
}

function truncate(text, length) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function formatNarrationRate(value) {
  return `${Number(value).toFixed(2)}x`;
}

function loadJson(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function persistJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function segmentText(text) {
  if (segmenter) {
    return [...segmenter.segment(text)];
  }

  const pieces = text.match(/[\u3400-\u9fff]{1,2}|[^\u3400-\u9fff]+/g) || [];
  return pieces.map((segment) => ({
    segment,
    isWordLike: /[\u3400-\u9fff]/.test(segment)
  }));
}

function collectGlossTokens(paragraphs) {
  const blocked = new Set(["一个", "两个", "说道", "这里", "如今", "只见", "不是", "不知"]);
  const tokenSet = new Set();

  for (const paragraph of paragraphs) {
    for (const { segment, isWordLike } of segmentText(paragraph)) {
      const clean = segment.trim();
      if (!isWordLike) continue;
      if (!/^[\u3400-\u9fff]{1,4}$/.test(clean)) continue;
      if (blocked.has(clean)) continue;
      tokenSet.add(clean);
    }
  }

  return [...tokenSet];
}

function normalizeGloss(value) {
  const text = `${value || ""}`.trim();
  if (!text) return "";
  if (/^[?.!\s]+$/.test(text)) return "";
  if (/^\?+$/.test(text)) return "";
  return text;
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve();
      return;
    }
    const request = indexedDB.open("water-margin-reader", 3);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("chapters")) {
        database.createObjectStore("chapters", { keyPath: "slug" });
      }
      if (!database.objectStoreNames.contains("translations")) {
        database.createObjectStore("translations", { keyPath: "slug" });
      }
      if (!database.objectStoreNames.contains("vocab")) {
        database.createObjectStore("vocab", { keyPath: "slug" });
      }
      if (!database.objectStoreNames.contains("wordGlosses")) {
        database.createObjectStore("wordGlosses", { keyPath: "slug" });
      }
      if (!database.objectStoreNames.contains("sentenceTranslations")) {
        database.createObjectStore("sentenceTranslations", { keyPath: "slug" });
      }
    };
    request.onsuccess = () => {
      db = request.result;
      resolve();
    };
    request.onerror = () => resolve();
  });
}

function dbGet(storeName, key) {
  return new Promise((resolve, reject) => {
    if (!db) {
      resolve(null);
      return;
    }
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

function dbPut(storeName, value) {
  return new Promise((resolve, reject) => {
    if (!db) {
      resolve();
      return;
    }
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const request = store.put(value);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
