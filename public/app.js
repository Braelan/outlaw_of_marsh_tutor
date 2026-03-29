const appState = {
  chapters: [],
  activeChapter: null,
  chapterContent: null,
  chapterTranslations: new Map(),
  vocabulary: [],
  bookInfo: null,
  pdfPage: 1,
  settings: loadJson("wm-settings", {
    showPinyin: true,
    showEnglish: false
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
    stopped: false
  }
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
  saveBookmark: document.querySelector("#save-bookmark"),
  resumeBookmark: document.querySelector("#resume-bookmark"),
  audioPlay: document.querySelector("#audio-play"),
  audioPause: document.querySelector("#audio-pause"),
  audioStop: document.querySelector("#audio-stop"),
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
      try {
        await ensureTranslations();
      } catch {
        elements.chapterMeta.textContent = `${appState.chapterContent?.paragraphs?.length || 0} reading sections · English unavailable`;
      }
    }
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
  elements.chapterTitle.textContent = chapter.title;
  elements.chapterMeta.textContent = `${chapter.paragraphs.length} reading sections`;
  renderChapterList();
  renderChapterContent();
  elements.loadingState.hidden = true;
  elements.storyContent.hidden = false;

  if (!appState.bookmark || appState.bookmark.chapterSlug !== slug) {
    saveBookmark();
  }

  if (appState.settings.showEnglish) {
    ensureTranslations()
      .then(() => renderChapterContent())
      .catch(() => {
        elements.chapterMeta.textContent = `${chapter.paragraphs.length} reading sections · English unavailable`;
      });
  } else {
    appState.chapterTranslations = new Map();
  }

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
    const translation = fragment.querySelector(".translation");
    const hanziLine = fragment.querySelector(".hanzi-line");

    block.dataset.index = String(index);
    if (
      appState.bookmark?.chapterSlug === appState.chapterContent.slug &&
      appState.bookmark?.paragraphIndex === index
    ) {
      block.classList.add("bookmarked");
    }

    block.addEventListener("click", () => {
      saveBookmark(index);
      renderChapterContent();
    });

    const translatedText = appState.chapterTranslations.get(index);
    if (appState.settings.showEnglish && translatedText) {
      translation.hidden = false;
      translation.textContent = translatedText;
    }

    if (appState.settings.showPinyin) {
      hanziLine.appendChild(renderRubyParagraph(paragraph));
    } else {
      hanziLine.textContent = paragraph;
    }

    elements.storyContent.appendChild(fragment);
  });

  renderVocabulary();
  restoreParagraphPosition();
}

function renderRubyParagraph(paragraph) {
  const wrapper = document.createDocumentFragment();
  for (const { segment } of segmentText(paragraph)) {
    if (!/[\u3400-\u9fff]/.test(segment)) {
      wrapper.append(document.createTextNode(segment));
      continue;
    }

    const ruby = document.createElement("ruby");
    ruby.className = "ruby-word";
    ruby.textContent = segment;

    const rt = document.createElement("rt");
    rt.textContent = toPinyin(segment);
    ruby.appendChild(rt);
    wrapper.appendChild(ruby);
  }
  return wrapper;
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

  const cached = await dbGet("translations", appState.chapterContent.slug);
  if (cached?.translations?.length) {
    appState.chapterTranslations = new Map(cached.translations.map((text, index) => [index, text]));
    return;
  }

  const paragraphChunks = appState.chapterContent.paragraphs.map(splitForTranslation);
  const flatChunks = paragraphChunks.flat();
  const chunkTranslations = await translateMany(flatChunks);

  let cursor = 0;
  const translations = paragraphChunks.map((chunks) => {
    const joined = chunkTranslations.slice(cursor, cursor + chunks.length).filter(Boolean).join(" ");
    cursor += chunks.length;
    return joined;
  });

  appState.chapterTranslations = new Map(translations.map((text, index) => [index, text]));
  await dbPut("translations", { slug: appState.chapterContent.slug, translations });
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

function startNarration() {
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

  if (appState.audio.chapterSlug !== appState.chapterContent.slug) {
    appState.audio.sentenceIndex = 0;
  }

  appState.audio.chapterSlug = appState.chapterContent.slug;
  speakFromIndex(appState.audio.sentenceIndex || 0);
}

function speakFromIndex(index) {
  if (index >= appState.speech.sentences.length) {
    stopNarration();
    elements.audioStatus.textContent = "Narration finished for this chapter.";
    return;
  }

  const sentence = appState.speech.sentences[index];
  const utterance = new SpeechSynthesisUtterance(sentence.text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.92;
  utterance.pitch = 1;
  utterance.onstart = () => {
    appState.audio.chapterSlug = appState.chapterContent.slug;
    appState.audio.sentenceIndex = index;
    appState.audio.status = "playing";
    persistAudioState();
    updateAudioStatus(sentence.text);
  };
  utterance.onend = () => {
    if (appState.speech.stopped) return;
    appState.audio.sentenceIndex = index + 1;
    persistAudioState();
    speakFromIndex(index + 1);
  };
  utterance.onerror = () => {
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
  appState.audio.status = "paused";
  persistAudioState();
  updateAudioStatus();
}

function stopNarration(silent = false) {
  if ("speechSynthesis" in window) {
    appState.speech.stopped = true;
    speechSynthesis.cancel();
  }
  appState.audio.status = "idle";
  persistAudioState();
  if (!silent) updateAudioStatus();
}

function updateAudioStatus(currentSentence = "") {
  const saved = appState.audio;
  if (saved.status === "playing") {
    elements.audioStatus.textContent = currentSentence
      ? `Narrating: ${truncate(currentSentence, 48)}`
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

function buildSentences(paragraphs) {
  const sentences = [];
  for (const paragraph of paragraphs) {
    const parts = paragraph
      .split(/(?<=[。！？!?；;])/)
      .map((part) => part.trim())
      .filter(Boolean);
    for (const text of parts) {
      sentences.push({ text });
    }
  }
  return sentences;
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
    const response = await fetchJson("/api/translate", {
      method: "POST",
      body: JSON.stringify({ texts: batch })
    });
    output.push(...response.translations);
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

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve();
      return;
    }
    const request = indexedDB.open("water-margin-reader", 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("chapters", { keyPath: "slug" });
      database.createObjectStore("translations", { keyPath: "slug" });
      database.createObjectStore("vocab", { keyPath: "slug" });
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
