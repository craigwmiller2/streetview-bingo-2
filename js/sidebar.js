import { CORE_ITEMS } from "./items.js";
import { SOLAR_ICONS, hydrateSolarIcons } from "./icons.js";
import { getTodaysChallenge, buildStreetViewUrl } from "./daily-challenges.js";

const ROUND_DURATION_SECONDS = 600; // 10 minutes

const DEFAULT_LIFETIME_STATS = {
    totalGames: 0,
    totalItemsFound: 0,
    totalTimeMs: 0,
    totalDistanceMeters: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastPlayedDate: null,
    dailyChallengeWins: 0,
};

// --- PRE-LOADED AUDIO LIBRARIES ---
const itemSoundLibrary = {};

const startCountdownSounds = [
    { id: "classic", audio: new Audio(browser.runtime.getURL("audio/countdown.mp3")) },
    { id: "gt_racing", audio: new Audio(browser.runtime.getURL("audio/gran-turismo-countdown.mp3")) },
];

const endCountdownSounds = [
    { id: "sonic_drowning", audio: new Audio(browser.runtime.getURL("audio/sonic-drowning.mp3")), triggerAt: 12 },
    { id: "countdown_clock", audio: new Audio(browser.runtime.getURL("audio/countdown-clock.ogg")), triggerAt: 30 },
    { id: "final_countdown", audio: new Audio(browser.runtime.getURL("audio/final-countdown.ogg")), triggerAt: 17 },
    { id: "mgs_countdown", audio: new Audio(browser.runtime.getURL("audio/mgs-alert-music.ogg")), triggerAt: 44 },
];

const gameoverSounds = [
    { id: "sonic_gameover", audio: new Audio(browser.runtime.getURL("audio/gameover.mp3")) },
    { id: "sonic_3_gameover", audio: new Audio(browser.runtime.getURL("audio/sonic-3-gameover.mp3")) },
    { id: "dave_gameover", audio: new Audio(browser.runtime.getURL("audio/dave-fail.ogg")) },
    { id: "elden_ring", audio: new Audio(browser.runtime.getURL("audio/elden-ring-death.ogg")) },
    { id: "snake_gameover", audio: new Audio(browser.runtime.getURL("audio/snake-gameover.ogg")) },
    { id: "aliens_gameover", audio: new Audio(browser.runtime.getURL("audio/aliens-gameover.ogg")) },
    { id: "lost_gameover", audio: new Audio(browser.runtime.getURL("audio/lost-gameover.ogg")) },
];

const bingoSounds = [
    { id: "sonic_bingo", audio: new Audio(browser.runtime.getURL("audio/sonic-bingo.mp3")) },
    { id: "ff_bingo", audio: new Audio(browser.runtime.getURL("audio/final-fantasy-bingo.ogg")) },
];

function initAudioLibrary() {
    CORE_ITEMS.forEach((item) => {
        if (item.sfx && !itemSoundLibrary[item.sfx]) {
            const audio = new Audio(browser.runtime.getURL(`audio/sfx/${item.sfx}.ogg`));
            audio.load();
            itemSoundLibrary[item.sfx] = audio;
        }
    });

    const defaultTick = new Audio(browser.runtime.getURL("audio/tick.mp3"));
    defaultTick.load();
    itemSoundLibrary["default"] = defaultTick;

    [...startCountdownSounds, ...endCountdownSounds, ...gameoverSounds, ...bingoSounds].forEach((entry) => {
        entry.audio.load();
    });
}

// Game State
let gameState = {
    isRunning: false,
    isPaused: false,
    mode: "Standard", // "Standard" | "Daily Country"
    dailyChallenge: { country: "", flag: "", spotName: "", lat: 0, lng: 0 },
    timeRemaining: ROUND_DURATION_SECONDS,
    timerInterval: null,
    countdownInterval: null,
    activeStartSound: null,
    activeEndCountdown: null,
    activeGameOverSound: null,
    activeBingoSound: null,
    startTime: null,
    pauseStartedAt: null,
    totalPausedMs: 0,
    boardItems: [...CORE_ITEMS],
    finds: [], // { item, coords, image, timestamp }
    totalDistanceMeters: 0,
    isMuted: false,
};

// DOM References
const gridEl = document.getElementById("bingo-grid");
const timerEl = document.getElementById("timer-display");
const scoreEl = document.getElementById("score-display");
const startBtn = document.getElementById("start-btn");
const startBtnLabel = document.getElementById("start-btn-label");
const pauseBtn = document.getElementById("pause-btn");
const pauseBtnIcon = document.getElementById("pause-btn-icon");
const pauseBtnLabel = document.getElementById("pause-btn-label");
const endBtn = document.getElementById("end-btn");
const openMapsBtn = document.getElementById("open-maps-btn");
const openMapsIcon = document.getElementById("open-maps-icon");
const openMapsLabel = document.getElementById("open-maps-label");
const muteBtn = document.getElementById("mute-btn");
const openStatsBtn = document.getElementById("open-stats-btn");
const statusMsg = document.getElementById("status-msg");
const modeTabs = document.querySelectorAll(".mode-tab");
const dailyBanner = document.getElementById("daily-banner");
const dailyCountryNameEl = document.getElementById("daily-country-name");
const countdownOverlay = document.getElementById("countdown-overlay");
const countdownNumber = document.getElementById("countdown-number");
const dailyCountryFlagEl = document.getElementById("daily-country-flag");
const dailyStatusBadgeEl = document.getElementById("daily-status-badge");
const dailyBestScoreEl = document.getElementById("daily-best-score");

// --- INITIALIZATION ---
async function init() {
    initAudioLibrary();
    hydrateSolarIcons();

    // Display current extension version
    const manifest = browser.runtime.getManifest();
    const versionEl = document.getElementById("ext-version");
    if (versionEl) {
        versionEl.textContent = `v${manifest.version}`;
    }

    const stored = await browser.storage.local.get(["isMuted"]);
    gameState.isMuted = Boolean(stored.isMuted);
    updateMuteIcon();

    // Load today's curated Street View challenge
    gameState.dailyChallenge = getTodaysChallenge();
    dailyCountryFlagEl.textContent = gameState.dailyChallenge.flag;
    dailyCountryNameEl.textContent = `${gameState.dailyChallenge.country} (${gameState.dailyChallenge.spotName})`;
    await updateDailyChallengeHUD();

    gameState.boardItems = [...CORE_ITEMS];
    renderGrid();
    bindEvents();
}

function bindEvents() {
    // Mode Switcher
    modeTabs.forEach((tab) => {
        tab.addEventListener("click", () => {
            if (gameState.isRunning) return;
            modeTabs.forEach((t) => t.classList.remove("active"));
            tab.classList.add("active");

            gameState.mode = tab.dataset.mode;
            if (gameState.mode === "Daily Country") {
                dailyBanner.classList.remove("hidden");
                openMapsIcon.innerHTML = "";
                openMapsLabel.textContent = `${gameState.dailyChallenge.flag} Drop into ${gameState.dailyChallenge.country}`;
                if (startBtnLabel) startBtnLabel.textContent = "Start 10 Minute Daily Challenge";
                statusMsg.textContent = `Drop into ${gameState.dailyChallenge.spotName} and press Start!`;
            } else {
                dailyBanner.classList.add("hidden");
                openMapsIcon.innerHTML = SOLAR_ICONS.mapPoint;
                openMapsLabel.textContent = "Open Google Maps";
                if (startBtnLabel) startBtnLabel.textContent = "Start 10 Minute Round";
                statusMsg.textContent = "Press Start to begin your scavenger hunt.";
            }
        });
    });

    // Open Google Maps or Curated Street View Starting Point
    openMapsBtn.addEventListener("click", async () => {
        const targetUrl =
            gameState.mode === "Daily Country"
                ? buildStreetViewUrl(gameState.dailyChallenge)
                : "https://www.google.com/maps";

        const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (activeTab && (!activeTab.url || activeTab.url === "about:newtab" || activeTab.url === "about:home")) {
            await browser.tabs.update(activeTab.id, { url: targetUrl });
        } else {
            await browser.tabs.create({ url: targetUrl });
        }
    });

    // Start Round
    startBtn.addEventListener("click", startRound);

    // Pause / Resume Round
    if (pauseBtn) {
        pauseBtn.addEventListener("click", togglePauseRound);
    }

    // End Round Early
    endBtn.addEventListener("click", () => finishRound(false));

    // Mute Toggle
    muteBtn.addEventListener("click", async () => {
        gameState.isMuted = !gameState.isMuted;
        updateMuteIcon();
        if (gameState.isMuted) {
            stopAllRoundAudio();
        }
        await browser.storage.local.set({ isMuted: gameState.isMuted });
    });

    // Open Stats / World Map Page
    openStatsBtn.addEventListener("click", () => {
        browser.tabs.create({ url: browser.runtime.getURL("stats.html") });
    });
}

// --- ROUND AUDIO SELECTION & PLAYBACK ---
function selectRoundAudioTracks() {
    gameState.activeStartSound = startCountdownSounds[Math.floor(Math.random() * startCountdownSounds.length)].audio;
    gameState.activeEndCountdown = endCountdownSounds[Math.floor(Math.random() * endCountdownSounds.length)];
    gameState.activeGameOverSound = gameoverSounds[Math.floor(Math.random() * gameoverSounds.length)].audio;
    gameState.activeBingoSound = bingoSounds[Math.floor(Math.random() * bingoSounds.length)].audio;
}

function playTrack(audioObj, volume = 0.7) {
    if (gameState.isMuted || !audioObj) return;
    audioObj.volume = volume;
    audioObj.currentTime = 0;
    audioObj.play().catch((err) => console.warn("Audio playback blocked:", err));
}

function stopTrack(audioObj) {
    if (!audioObj) return;
    audioObj.pause();
    audioObj.currentTime = 0;
}

function stopAllRoundAudio() {
    stopTrack(gameState.activeStartSound);
    if (gameState.activeEndCountdown) {
        stopTrack(gameState.activeEndCountdown.audio);
    }
    stopTrack(gameState.activeGameOverSound);
    stopTrack(gameState.activeBingoSound);
}

// --- CORE ROUND LOGIC ---
function startRound() {
    clearInterval(gameState.timerInterval);
    clearInterval(gameState.countdownInterval);
    stopAllRoundAudio();
    selectRoundAudioTracks();

    gameState.isRunning = false;
    gameState.isPaused = false;
    gameState.pauseStartedAt = null;
    gameState.totalPausedMs = 0;
    gameState.timeRemaining = ROUND_DURATION_SECONDS;
    gameState.finds = [];
    gameState.totalDistanceMeters = 0;
    gameState.boardItems = [...CORE_ITEMS];

    startBtn.classList.add("hidden");
    if (pauseBtn) {
        pauseBtn.classList.remove("hidden");
        pauseBtn.disabled = true;
        resetPauseButtonUI();
    }
    endBtn.classList.remove("hidden");
    endBtn.disabled = true;
    gridEl.classList.add("is-locked");
    gridEl.classList.remove("is-paused");
    modeTabs.forEach((t) => (t.disabled = true));
    updateScoreDisplay();
    updateTimerDisplay();
    renderGrid();

    statusMsg.textContent = "Get ready...";

    playTrack(gameState.activeStartSound, 0.75);

    let count = 3;
    showCountdownStep(count, false);

    gameState.countdownInterval = setInterval(() => {
        count--;

        if (count > 0) {
            showCountdownStep(count, false);
        } else if (count === 0) {
            showCountdownStep("GO!", true);
            beginActiveGameplay();
        } else {
            clearInterval(gameState.countdownInterval);
            countdownOverlay.classList.add("hidden");
        }
    }, 900);
}

function showCountdownStep(text, isGo) {
    countdownOverlay.classList.remove("hidden");
    countdownNumber.textContent = text;
    countdownNumber.classList.toggle("is-go", isGo);

    countdownNumber.style.animation = "none";
    countdownNumber.offsetHeight;
    countdownNumber.style.animation = "";
}

function beginActiveGameplay() {
    gameState.isRunning = true;
    gameState.isPaused = false;
    gameState.startTime = Date.now();
    if (pauseBtn) pauseBtn.disabled = false;
    endBtn.disabled = false;
    gridEl.classList.remove("is-locked");

    statusMsg.textContent = getActiveHuntingStatus();
    startTimerLoop();
}

function startTimerLoop() {
    clearInterval(gameState.timerInterval);
    gameState.timerInterval = setInterval(() => {
        if (gameState.isPaused) return;

        gameState.timeRemaining--;
        updateTimerDisplay();

        if (
            !gameState.isMuted &&
            gameState.activeEndCountdown &&
            gameState.timeRemaining <= gameState.activeEndCountdown.triggerAt &&
            gameState.timeRemaining > 0 &&
            gameState.activeEndCountdown.audio.paused
        ) {
            playTrack(gameState.activeEndCountdown.audio, 0.65);
        }

        if (gameState.timeRemaining <= 0) {
            finishRound(true);
        }
    }, 1000);
}

function togglePauseRound() {
    if (!gameState.isRunning) return;

    if (!gameState.isPaused) {
        // Pause the round
        gameState.isPaused = true;
        gameState.pauseStartedAt = Date.now();
        clearInterval(gameState.timerInterval);

        gridEl.classList.add("is-locked", "is-paused");
        if (pauseBtnIcon) pauseBtnIcon.innerHTML = SOLAR_ICONS.play;
        if (pauseBtnLabel) pauseBtnLabel.textContent = "Resume";
        statusMsg.textContent = "⏸️ Round paused — grid locked.";

        // Pause tension track if currently playing
        if (gameState.activeEndCountdown && !gameState.activeEndCountdown.audio.paused) {
            gameState.activeEndCountdown.audio.pause();
        }
    } else {
        // Resume the round
        gameState.isPaused = false;
        if (gameState.pauseStartedAt) {
            gameState.totalPausedMs += Date.now() - gameState.pauseStartedAt;
            gameState.pauseStartedAt = null;
        }

        gridEl.classList.remove("is-locked", "is-paused");
        resetPauseButtonUI();
        statusMsg.textContent = getActiveHuntingStatus();

        // Resume tension track if inside its trigger window
        if (
            !gameState.isMuted &&
            gameState.activeEndCountdown &&
            gameState.timeRemaining <= gameState.activeEndCountdown.triggerAt &&
            gameState.timeRemaining > 0
        ) {
            gameState.activeEndCountdown.audio.play().catch(() => {});
        }

        startTimerLoop();
    }
}

function resetPauseButtonUI() {
    if (pauseBtnIcon) pauseBtnIcon.innerHTML = SOLAR_ICONS.pause || "⏸";
    if (pauseBtnLabel) pauseBtnLabel.textContent = "Pause";
}

function getActiveHuntingStatus() {
    return gameState.mode === "Daily Country"
        ? `Hunting in ${gameState.dailyChallenge.flag} ${gameState.dailyChallenge.country}...`
        : "Round active! Click items as you spot them.";
}

function renderGrid() {
    gridEl.innerHTML = "";

    gameState.boardItems.forEach((item) => {
        const cell = document.createElement("button");
        cell.className = "grid-cell";
        cell.dataset.id = item.id;

        const label = document.createElement("span");
        label.textContent = item.name;
        cell.appendChild(label);

        const existingFind = gameState.finds.find((f) => f.item === item.id);
        if (existingFind) {
            cell.classList.add("found");
            if (existingFind.image) {
                cell.style.backgroundImage = `url("${existingFind.image}")`;
                cell.classList.add("has-thumbnail");
            }
            attachRemoveButton(cell, item);
        }

        cell.addEventListener("click", () => handleItemClick(item, cell));
        gridEl.appendChild(cell);
    });
}

function attachRemoveButton(cellEl, item) {
    if (cellEl.querySelector(".cell-remove-btn")) return;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "cell-remove-btn";
    removeBtn.title = `Remove ${item.name}`;
    removeBtn.setAttribute("aria-label", `Remove ${item.name}`);
    removeBtn.textContent = "×";

    removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        handleRemoveItem(item, cellEl);
    });

    cellEl.appendChild(removeBtn);
}

function handleRemoveItem(item, cellEl) {
    if (!gameState.isRunning || gameState.isPaused) return;

    const idx = gameState.finds.findIndex((f) => f.item === item.id);
    if (idx === -1) return;

    // Remove from finds and recalculate total distance across remaining finds
    gameState.finds.splice(idx, 1);
    recalculateTotalDistance();

    // Restore cell to blank unfound state
    cellEl.classList.remove("found", "has-thumbnail");
    cellEl.style.backgroundImage = "";
    const removeBtn = cellEl.querySelector(".cell-remove-btn");
    if (removeBtn) removeBtn.remove();

    updateScoreDisplay();
    statusMsg.textContent = `Removed: ${item.name} (${gameState.finds.length}/25)`;
}

function recalculateTotalDistance() {
    let total = 0;
    let prevCoords = null;
    for (const find of gameState.finds) {
        if (find.coords) {
            if (prevCoords) {
                total += calculateHaversineMeters(prevCoords, find.coords);
            }
            prevCoords = find.coords;
        }
    }
    gameState.totalDistanceMeters = total;
}

async function handleItemClick(item, cellEl) {
    if (!gameState.isRunning || gameState.isPaused) return;
    if (cellEl.classList.contains("found")) return;

    statusMsg.textContent = `Checking tab & capturing ${item.name}...`;
    const captureResult = await browser.runtime.sendMessage({ action: "take_screenshot" });

    if (!captureResult || !captureResult.success) {
        if (captureResult?.reason === "NOT_GOOGLE_MAPS") {
            statusMsg.textContent = "⚠️ Switch to your Google Maps tab first!";
        } else {
            statusMsg.textContent = "⚠️ Capture failed — try clicking again.";
        }
        return;
    }

    cellEl.classList.add("found");
    playItemSfx(item.sfx);

    const coords = captureResult.url ? parseCoordsFromUrl(captureResult.url) : null;
    const image = captureResult.image || "";

    if (image) {
        cellEl.style.backgroundImage = `url("${image}")`;
        cellEl.classList.add("has-thumbnail");
    }

    attachRemoveButton(cellEl, item);

    if (coords && gameState.finds.length > 0) {
        const prevWithCoords = [...gameState.finds].reverse().find((f) => f.coords);
        if (prevWithCoords) {
            gameState.totalDistanceMeters += calculateHaversineMeters(prevWithCoords.coords, coords);
        }
    }

    gameState.finds.push({
        item: item.id,
        coords,
        image,
        timestamp: Date.now(),
    });

    updateScoreDisplay();
    statusMsg.textContent = `Found: ${item.name} (${gameState.finds.length}/25)`;

    if (gameState.finds.length === CORE_ITEMS.length) {
        finishRound(false);
    }
}

async function finishRound(isTimeout) {
    clearInterval(gameState.timerInterval);
    clearInterval(gameState.countdownInterval);
    stopTrack(gameState.activeStartSound);
    if (gameState.activeEndCountdown) {
        stopTrack(gameState.activeEndCountdown.audio);
    }
    countdownOverlay.classList.add("hidden");

    const wasRunning = gameState.isRunning;
    if (gameState.isPaused && gameState.pauseStartedAt) {
        gameState.totalPausedMs += Date.now() - gameState.pauseStartedAt;
    }

    gameState.isRunning = false;
    gameState.isPaused = false;
    const endTime = Date.now();
    const activeDurationMs = Math.max(0, endTime - gameState.startTime - gameState.totalPausedMs);

    startBtn.classList.remove("hidden");
    if (pauseBtn) {
        pauseBtn.classList.add("hidden");
        pauseBtn.disabled = false;
        resetPauseButtonUI();
    }
    endBtn.classList.add("hidden");
    endBtn.disabled = false;
    gridEl.classList.add("is-locked");
    gridEl.classList.remove("is-paused");
    modeTabs.forEach((t) => (t.disabled = false));
    timerEl.classList.remove("warning", "danger");

    if (!wasRunning) {
        statusMsg.textContent = "Round cancelled.";
        return;
    }

    const isBingo = gameState.finds.length === CORE_ITEMS.length;
    if (isBingo) {
        playTrack(gameState.activeBingoSound, 0.8);
    } else if (isTimeout) {
        playTrack(gameState.activeGameOverSound, 0.8);
    }

    statusMsg.textContent = isTimeout
        ? "Time's up! Generating summary..."
        : isBingo
          ? "🎉 BINGO! Opening summary..."
          : "Round complete! Opening summary...";

    const modeLabel =
        gameState.mode === "Daily Country"
            ? `Daily Challenge (${gameState.dailyChallenge.flag} ${gameState.dailyChallenge.country})`
            : "Standard";

    let dailyResult = null;
    if (gameState.mode === "Daily Country") {
        dailyResult = await evaluateDailyChallenge(gameState.finds, gameState.dailyChallenge.country);
        await updateDailyChallengeHUD();
    }

    await browser.storage.local.set({
        current_game: gameState.finds,
        start_time: endTime - activeDurationMs,
        end_time: endTime,
        session_items: gameState.boardItems,
        current_game_mode: modeLabel,
        session_distance: gameState.totalDistanceMeters,
        daily_result: dailyResult,
    });

    const validCoordFinds = gameState.finds.filter((f) => f.coords);
    let sessionLocation = null;
    if (validCoordFinds.length > 0) {
        const totals = validCoordFinds.reduce(
            (acc, f) => {
                acc.lat += f.coords.lat;
                acc.lng += f.coords.lng;
                return acc;
            },
            { lat: 0, lng: 0 },
        );
        sessionLocation = {
            lat: totals.lat / validCoordFinds.length,
            lng: totals.lng / validCoordFinds.length,
        };
    }

    await recordLifetimeStats({
        date: new Date().toISOString(),
        mode: modeLabel,
        findsCount: gameState.finds.length,
        isBingo: gameState.finds.length === CORE_ITEMS.length,
        durationMs: activeDurationMs,
        distanceMeters: gameState.totalDistanceMeters,
        foundItemIds: gameState.finds.map((f) => f.item),
        location: sessionLocation,
    });

    if (gameState.finds.length > 0) {
        browser.tabs.create({ url: browser.runtime.getURL("summary.html") });
    } else {
        statusMsg.textContent = "Round ended with 0 items found.";
    }
}

// --- LIFETIME STATS PERSISTENCE ---
async function recordLifetimeStats(sessionSummary) {
    const data = await browser.storage.local.get(["lifetime_stats", "game_history"]);

    const stats = {
        ...DEFAULT_LIFETIME_STATS,
        ...(data.lifetime_stats || {}),
    };

    stats.totalGames += 1;
    stats.totalItemsFound += sessionSummary.findsCount;
    stats.totalTimeMs += sessionSummary.durationMs;
    stats.totalDistanceMeters += sessionSummary.distanceMeters;

    const todayStr = new Date().toISOString().slice(0, 10);
    const yesterdayStr = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

    if (stats.lastPlayedDate === todayStr) {
        // Streak stays intact
    } else if (stats.lastPlayedDate === yesterdayStr) {
        stats.currentStreak += 1;
    } else {
        stats.currentStreak = 1;
    }

    stats.lastPlayedDate = todayStr;
    if (stats.currentStreak > stats.bestStreak) {
        stats.bestStreak = stats.currentStreak;
    }

    const history = data.game_history || [];
    history.push(sessionSummary);

    await browser.storage.local.set({
        lifetime_stats: stats,
        game_history: history,
    });
}

// --- HELPERS ---
function playItemSfx(sfxName) {
    if (gameState.isMuted) return;

    const sound = (sfxName && itemSoundLibrary[sfxName]) || itemSoundLibrary["default"];
    if (sound) {
        sound.volume = 0.7;
        sound.currentTime = 0;
        sound.play().catch((err) => console.warn("Item SFX blocked:", err));
    }
}

function parseCoordsFromUrl(url) {
    const match = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (!match) return null;
    return {
        lat: parseFloat(match[1]),
        lng: parseFloat(match[2]),
    };
}

function calculateHaversineMeters(coord1, coord2) {
    const R = 6371e3;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(coord2.lat - coord1.lat);
    const dLon = toRad(coord2.lng - coord1.lng);
    const a =
        Math.sin(dLat / 2) ** 2 + Math.cos(toRad(coord1.lat)) * Math.cos(toRad(coord2.lat)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// --- DAILY COUNTRY CHALLENGE LOGIC ---
async function updateDailyChallengeHUD() {
    const todayKey = new Date().toISOString().slice(0, 10);
    const data = await browser.storage.local.get("daily_stats");
    const dailyStats = data.daily_stats || {};
    const todayStats = dailyStats[todayKey] || { best: 0, completed: false };

    dailyBestScoreEl.textContent = `${todayStats.best} / 25`;

    if (todayStats.completed) {
        dailyStatusBadgeEl.textContent = "COMPLETED ✓";
        dailyStatusBadgeEl.classList.add("completed");
    } else {
        dailyStatusBadgeEl.textContent = "UNCOMPLETED";
        dailyStatusBadgeEl.classList.remove("completed");
    }
}

async function evaluateDailyChallenge(finds, targetCountryName) {
    const validFinds = finds.filter((f) => f.coords);
    if (validFinds.length === 0) {
        return { targetCountry: targetCountryName, verified: false, score: 0, completed: false };
    }

    const sampleCoords = validFinds[0].coords;
    const detectedCountry = await detectCountryFromCoords(sampleCoords.lat, sampleCoords.lng);

    const isMatch =
        detectedCountry &&
        (detectedCountry.toLowerCase().includes(targetCountryName.toLowerCase()) ||
            targetCountryName.toLowerCase().includes(detectedCountry.toLowerCase()));

    const todayKey = new Date().toISOString().slice(0, 10);
    const data = await browser.storage.local.get(["daily_stats", "lifetime_stats"]);
    const dailyStats = data.daily_stats || {};
    if (!dailyStats[todayKey]) {
        dailyStats[todayKey] = { best: 0, completed: false };
    }

    let newlyCompleted = false;
    if (isMatch) {
        if (finds.length > dailyStats[todayKey].best) {
            dailyStats[todayKey].best = finds.length;
        }
        if (finds.length === CORE_ITEMS.length && !dailyStats[todayKey].completed) {
            dailyStats[todayKey].completed = true;
            newlyCompleted = true;

            const stats = {
                ...DEFAULT_LIFETIME_STATS,
                ...(data.lifetime_stats || {}),
            };
            stats.dailyChallengeWins += 1;
            await browser.storage.local.set({ lifetime_stats: stats });
        }
    }

    await browser.storage.local.set({ daily_stats: dailyStats });

    return {
        targetCountry: targetCountryName,
        detectedCountry: detectedCountry || "Unknown",
        verified: Boolean(isMatch),
        score: isMatch ? finds.length : 0,
        completed: dailyStats[todayKey].completed,
        newlyCompleted,
    };
}

async function detectCountryFromCoords(lat, lng) {
    try {
        const res = await fetch(browser.runtime.getURL("data/world.geojson"));
        if (res.ok) {
            const geojson = await res.json();
            const found = findCountryInGeoJSON(geojson, lng, lat);
            if (found) return found;
        }
    } catch (_) {
        // Fallback to Nominatim if world.geojson isn't added yet
    }

    try {
        const resp = await fetch(
            `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=3&accept-language=en`,
            { headers: { "User-Agent": "StreetViewBingo/2.0" } },
        );
        const json = await resp.json();
        return json?.address?.country || null;
    } catch (err) {
        console.warn("Country lookup failed:", err);
        return null;
    }
}

function findCountryInGeoJSON(geojson, lng, lat) {
    // 1. Exact point-in-polygon check first
    for (const feature of geojson.features || []) {
        const geom = feature.geometry;
        if (!geom) continue;
        const polygons =
            geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
        for (const poly of polygons) {
            if (pointInRing([lng, lat], poly[0])) {
                return feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.name || null;
            }
        }
    }

    // 2. Coastal / island fallback: match nearest country within ~1.5 degrees (~150 km)
    let closestCountry = null;
    let minSqDist = 1.5 * 1.5;

    for (const feature of geojson.features || []) {
        const geom = feature.geometry;
        if (!geom) continue;
        const polygons =
            geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];

        for (const poly of polygons) {
            const ring = poly[0];
            for (let i = 0; i < ring.length; i++) {
                const dx = ring[i][0] - lng;
                const dy = ring[i][1] - lat;
                const sqDist = dx * dx + dy * dy;
                if (sqDist < minSqDist) {
                    minSqDist = sqDist;
                    closestCountry =
                        feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.name || null;
                }
            }
        }
    }

    return closestCountry;
}

function pointInRing(point, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0],
            yi = ring[i][1];
        const xj = ring[j][0],
            yj = ring[j][1];
        const intersect = yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi;
        if (intersect) inside = !inside;
    }
    return inside;
}

function updateTimerDisplay() {
    const mins = Math.floor(gameState.timeRemaining / 60);
    const secs = gameState.timeRemaining % 60;
    timerEl.textContent = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

    timerEl.classList.remove("warning", "danger");
    if (gameState.timeRemaining <= 30) {
        timerEl.classList.add("danger");
    } else if (gameState.timeRemaining <= 120) {
        timerEl.classList.add("warning");
    }
}

function updateScoreDisplay() {
    scoreEl.textContent = `${gameState.finds.length} / ${CORE_ITEMS.length}`;
}

function updateMuteIcon() {
    muteBtn.innerHTML = gameState.isMuted ? SOLAR_ICONS.volumeMuted : SOLAR_ICONS.volumeHigh;
}

init();
