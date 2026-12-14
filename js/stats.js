import { CORE_ITEMS } from "./items.js";
import { hydrateSolarIcons } from "./icons.js";

let worldMap = null;
let geoJsonLayer = null;
let pinsLayerGroup = null;
let cachedGeoJson = null;
let cachedHistory = [];

function getItemDisplayName(id) {
    const match = CORE_ITEMS.find((item) => item.id === id);
    return match ? match.name : id;
}

async function initStatsPage() {
    hydrateSolarIcons();
    const data = await browser.storage.local.get(["lifetime_stats", "game_history"]);
    const stats = data.lifetime_stats || {
        totalGames: 0,
        totalItemsFound: 0,
        totalTimeMs: 0,
        totalDistanceMeters: 0,
        currentStreak: 0,
        bestStreak: 0,
        dailyChallengeWins: 0,
    };
    cachedHistory = data.game_history || [];

    // 1. Populate KPI Cards
    document.getElementById("kpi-games").textContent = stats.totalGames;
    document.getElementById("kpi-items").textContent = stats.totalItemsFound;
    document.getElementById("kpi-time").textContent = formatDuration(stats.totalTimeMs);
    document.getElementById("kpi-distance").textContent =
        stats.totalDistanceMeters < 1000
            ? `${Math.floor(stats.totalDistanceMeters)} m`
            : `${(stats.totalDistanceMeters / 1000).toFixed(1)} km`;

    const streak = stats.currentStreak || 0;
    const best = stats.bestStreak || 0;
    document.getElementById("kpi-streak").textContent = `${streak} Day${streak === 1 ? "" : "s"}`;
    document.getElementById("kpi-best-streak").textContent = `Best: ${best} Day${best === 1 ? "" : "s"}`;
    document.getElementById("kpi-daily-wins").textContent = stats.dailyChallengeWins || 0;

    // 2. Initialize Offline World Map
    worldMap = L.map("world-map", {
        preferCanvas: true,
        attributionControl: false,
        minZoom: 2,
        maxZoom: 18,
    }).setView([22, 10], 2);

    pinsLayerGroup = L.markerClusterGroup({
        maxClusterRadius: 35,
        spiderfyOnMaxZoom: true,
        showCoverageOnHover: false,
    }).addTo(worldMap);

    try {
        const res = await fetch(browser.runtime.getURL("data/world.geojson"));
        if (res.ok) {
            cachedGeoJson = await res.json();
        }
    } catch (err) {
        console.warn("Could not load data/world.geojson:", err);
    }

    renderWorldMap("all");

    // 3. Render Item Find Breakdown & Recent History
    renderItemLeaderboard(cachedHistory);
    renderHistoryTable(cachedHistory);

    // 4. Bind Filter Pills & Reset Button
    document.querySelectorAll(".filter-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
            btn.classList.add("active");
            renderWorldMap(btn.dataset.filter);
        });
    });

    document.getElementById("copy-discord-btn").addEventListener("click", async () => {
        const btn = document.getElementById("copy-discord-btn");
        const labelSpan = btn.querySelector("span:last-child");
        const originalText = labelSpan.textContent;

        const snippet = buildDiscordSnippet(stats, cachedHistory);

        try {
            await navigator.clipboard.writeText(snippet);
            labelSpan.textContent = "Copied Stats!";
            btn.style.backgroundColor = "#059669";
            setTimeout(() => {
                labelSpan.textContent = originalText;
                btn.style.backgroundColor = "";
            }, 2000);
        } catch (err) {
            console.error("Failed to copy Discord stats:", err);
            labelSpan.textContent = "Copy Failed";
            setTimeout(() => {
                labelSpan.textContent = originalText;
            }, 2000);
        }
    });

    document.getElementById("reset-stats-btn").addEventListener("click", async () => {
        if (confirm("Reset all lifetime stats, streaks, and world map pins? This cannot be undone.")) {
            await browser.storage.local.remove(["lifetime_stats", "game_history", "daily_stats"]);
            location.reload();
        }
    });
}

function renderWorldMap(filterMode) {
    pinsLayerGroup.clearLayers();
    if (geoJsonLayer) {
        worldMap.removeLayer(geoJsonLayer);
    }

    // Filter sessions by mode
    const filteredSessions = cachedHistory.filter((session) => {
        if (filterMode === "daily") return session.mode.toLowerCase().includes("daily");
        if (filterMode === "standard") return !session.mode.toLowerCase().includes("daily");
        return true;
    });

    const gamePins = [];
    const countryStatsMap = {}; // normalizedName -> { plays, bingos, bestScore, itemCounts }

    filteredSessions.forEach((session) => {
        const coords =
            session.location ||
            (session.pins && session.pins.length > 0 ? { lat: session.pins[0].lat, lng: session.pins[0].lng } : null);

        if (!coords) return;

        const isBingo = session.isBingo ?? session.findsCount === CORE_ITEMS.length;
        const dateLabel = new Date(session.date).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
        });

        gamePins.push({
            lat: coords.lat,
            lng: coords.lng,
            findsCount: session.findsCount,
            isBingo,
            mode: session.mode,
            dateLabel,
        });

        if (cachedGeoJson) {
            const country = findCountryForPin(cachedGeoJson, coords.lng, coords.lat);
            if (country) {
                const key = country.toLowerCase();
                if (!countryStatsMap[key]) {
                    countryStatsMap[key] = {
                        plays: 0,
                        bingos: 0,
                        bestScore: 0,
                        itemCounts: {},
                    };
                }

                const entry = countryStatsMap[key];
                entry.plays += 1;
                if (isBingo) entry.bingos += 1;
                if (session.findsCount > entry.bestScore) {
                    entry.bestScore = session.findsCount;
                }

                const itemIds = session.foundItemIds || (session.pins ? session.pins.map((p) => p.item) : []);
                itemIds.forEach((id) => {
                    entry.itemCounts[id] = (entry.itemCounts[id] || 0) + 1;
                });
            }
        }
    });

    // Draw Interactive Offline GeoJSON Countries
    if (cachedGeoJson) {
        geoJsonLayer = L.geoJSON(cachedGeoJson, {
            style: (feature) => {
                const rawName = feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.name || "";
                const stats = countryStatsMap[rawName.toLowerCase()];

                let fillColor = "#f8fafc";
                let borderColor = "#cbd5e1";

                if (stats?.bingos > 0) {
                    fillColor = "#6ee7b7";
                    borderColor = "#059669";
                } else if (stats?.plays > 0) {
                    fillColor = "#93c5fd";
                    borderColor = "#3b82f6";
                }

                return {
                    fillColor,
                    weight: 1,
                    opacity: 1,
                    color: borderColor,
                    fillOpacity: 1,
                };
            },
            onEachFeature: (feature, layer) => {
                const displayName =
                    feature.properties?.NAME ||
                    feature.properties?.ADMIN ||
                    feature.properties?.name ||
                    "Unknown Country";

                const stats = countryStatsMap[displayName.toLowerCase()] || null;
                layer.bindPopup(() => buildCountryPopupHtml(displayName, stats), {
                    maxWidth: 250,
                    className: "country-stats-popup",
                });

                // Subtle hover highlight
                layer.on("mouseover", () => {
                    layer.setStyle({ weight: 2, color: "#1d4ed8" });
                });
                layer.on("mouseout", () => {
                    geoJsonLayer.resetStyle(layer);
                });
            },
        }).addTo(worldMap);
        geoJsonLayer.bringToBack();
    }

    // Plot One Outcome Pin per Game (Green = 25/25 Bingo, Red = Incomplete)
    const boundsPoints = [];
    let bingoCountriesCount = 0;
    Object.values(countryStatsMap).forEach((s) => {
        if (s.bingos > 0) bingoCountriesCount += 1;
    });

    gamePins.forEach((game) => {
        const latLng = L.latLng(game.lat, game.lng);
        boundsPoints.push(latLng);

        const outcomeText = game.isBingo ? "25/25 BINGO 🎉" : `${game.findsCount}/25 Found`;
        const badgeColor = game.isBingo ? "#059669" : "#dc2626";

        L.circleMarker(latLng, {
            radius: 7,
            fillColor: game.isBingo ? "#10b981" : "#ef4444",
            color: "#ffffff",
            weight: 2,
            opacity: 1,
            fillOpacity: 0.95,
        })
            .bindPopup(
                `<div style="color:#0f172a; font-size:12px; min-width:130px;">
                    <strong style="color:${badgeColor}; font-size:13px;">${outcomeText}</strong><br>
                    <span>${game.mode}</span><br>
                    <small style="color:#475569;">${game.dateLabel}</small>
                </div>`,
            )
            .addTo(pinsLayerGroup);
    });

    const visitedCount = Object.keys(countryStatsMap).length;
    document.getElementById("world-pin-summary").textContent =
        `${gamePins.length} round${gamePins.length === 1 ? "" : "s"} • ${visitedCount} countr${visitedCount === 1 ? "y" : "ies"} played • ${bingoCountriesCount} Bingo'd`;

    if (boundsPoints.length > 0) {
        worldMap.fitBounds(L.latLngBounds(boundsPoints).pad(0.25), { maxZoom: 6 });
    } else {
        worldMap.setView([22, 10], 2);
    }
}

function buildCountryPopupHtml(countryName, stats) {
    const mapsUrl = `https://www.google.com/maps/search/${encodeURIComponent(countryName)}`;

    if (!stats) {
        return `
            <div class="country-popup-card">
                <div class="country-popup-header">
                    <strong>${countryName}</strong>
                    <span class="cp-badge cp-unplayed">Unplayed</span>
                </div>
                <p class="cp-empty">You haven't played a round in ${countryName} yet.</p>
                <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="cp-play-btn">
                    Play in ${countryName}
                </a>
            </div>
        `;
    }

    // Find the most frequently spotted item in this country
    let topItemText = "—";
    const entries = Object.entries(stats.itemCounts);
    if (entries.length > 0) {
        entries.sort((a, b) => b[1] - a[1]);
        const [topId, topCount] = entries[0];
        topItemText = `${getItemDisplayName(topId)} (${topCount}×)`;
    }

    const statusBadge =
        stats.bingos > 0
            ? `<span class="cp-badge cp-bingo">Bingo'd</span>`
            : `<span class="cp-badge cp-played">Played</span>`;

    return `
        <div class="country-popup-card">
            <div class="country-popup-header">
                <strong>${countryName}</strong>
                ${statusBadge}
            </div>
            <div class="cp-stats-grid">
                <div class="cp-stat">
                    <span>Played</span>
                    <strong>${stats.plays}×</strong>
                </div>
                <div class="cp-stat">
                    <span>Bingos</span>
                    <strong>${stats.bingos}</strong>
                </div>
                <div class="cp-stat">
                    <span>Best</span>
                    <strong>${stats.bestScore}/25</strong>
                </div>
            </div>
            <div class="cp-top-item">
                <span>Most Found:</span>
                <strong>${topItemText}</strong>
            </div>
            <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="cp-play-btn">
                Play in ${countryName}
            </a>
        </div>
    `;
}

function renderItemLeaderboard(history) {
    const counts = {};
    CORE_ITEMS.forEach((item) => (counts[item.id] = 0));

    history.forEach((session) => {
        const itemIds = session.foundItemIds || (session.pins ? session.pins.map((p) => p.item) : []);
        itemIds.forEach((id) => {
            if (counts[id] !== undefined) {
                counts[id] += 1;
            }
        });
    });

    const sorted = CORE_ITEMS.map((item) => ({
        id: item.id,
        name: item.name,
        count: counts[item.id] || 0,
    })).sort((a, b) => b.count - a.count);

    const maxCount = Math.max(...sorted.map((s) => s.count), 1);
    const container = document.getElementById("items-leaderboard");

    container.innerHTML = sorted
        .map((item) => {
            const pct = Math.round((item.count / maxCount) * 100);
            return `
                <div class="item-bar-row">
                    <div class="item-bar-meta">
                        <span>${item.name}</span>
                        <strong>${item.count}</strong>
                    </div>
                    <div class="item-bar-track">
                        <div class="item-bar-fill" style="width: ${pct}%"></div>
                    </div>
                </div>
            `;
        })
        .join("");
}

function renderHistoryTable(history) {
    const tbody = document.getElementById("history-tbody");
    if (history.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text-muted); text-align:center; padding:18px;">No rounds played yet. Start a game from the sidebar!</td></tr>`;
        return;
    }

    const recent = [...history].reverse().slice(0, 15);
    tbody.innerHTML = recent
        .map((session) => {
            const dateStr = new Date(session.date).toLocaleDateString("en-GB", {
                day: "2-digit",
                month: "short",
            });
            const isBingo = session.findsCount === CORE_ITEMS.length;
            const scoreHtml = isBingo
                ? `<span class="badge-bingo">25 / 25 🎉</span>`
                : `<strong>${session.findsCount} / 25</strong>`;
            const distStr =
                session.distanceMeters < 1000
                    ? `${Math.floor(session.distanceMeters)}m`
                    : `${(session.distanceMeters / 1000).toFixed(2)} km`;

            return `
                <tr>
                    <td>${dateStr}</td>
                    <td>${session.mode}</td>
                    <td>${scoreHtml}</td>
                    <td>${formatDuration(session.durationMs)}</td>
                    <td>${distStr}</td>
                </tr>
            `;
        })
        .join("");
}

function findCountryForPin(geojson, lng, lat) {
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

function formatDuration(ms) {
    const totalSecs = Math.floor((ms || 0) / 1000);
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    if (hrs > 0) return `${hrs}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
}

document.addEventListener("DOMContentLoaded", initStatsPage);

function buildDiscordSnippet(stats, history) {
    const totalBingos = history.filter((s) => s.isBingo ?? s.findsCount === CORE_ITEMS.length).length;

    const distText =
        stats.totalDistanceMeters < 1000
            ? `${Math.floor(stats.totalDistanceMeters)}m`
            : `${(stats.totalDistanceMeters / 1000).toFixed(1)} km`;

    // Tally countries & top item across history
    const visitedCountries = new Set();
    const bingoCountries = new Set();
    const itemCounts = {};

    history.forEach((session) => {
        const isBingo = session.isBingo ?? session.findsCount === CORE_ITEMS.length;
        const coords =
            session.location ||
            (session.pins && session.pins.length > 0 ? { lat: session.pins[0].lat, lng: session.pins[0].lng } : null);

        if (coords && cachedGeoJson) {
            const country = findCountryForPin(cachedGeoJson, coords.lng, coords.lat);
            if (country) {
                visitedCountries.add(country);
                if (isBingo) bingoCountries.add(country);
            }
        }

        const itemIds = session.foundItemIds || (session.pins ? session.pins.map((p) => p.item) : []);
        itemIds.forEach((id) => {
            itemCounts[id] = (itemCounts[id] || 0) + 1;
        });
    });

    let topItemLine = "";
    const topEntries = Object.entries(itemCounts).sort((a, b) => b[1] - a[1]);
    if (topEntries.length > 0) {
        const [topId, topCount] = topEntries[0];
        topItemLine = `\n📸 **Top Find:** ${getItemDisplayName(topId)} (${topCount}×)`;
    }

    return [
        `🌍 **Street View Bingo — Lifetime Stats**`,
        `🎮 **Games:** ${stats.totalGames} (${totalBingos} Bingo${totalBingos === 1 ? "" : "s"} 🎉)`,
        `🔍 **Items Found:** ${stats.totalItemsFound} • **Distance:** ${distText}`,
        `🗺️ **Countries:** ${visitedCountries.size} Played • ${bingoCountries.size} Bingo'd`,
        `🔥 **Streak:** ${stats.currentStreak || 0}d (Best: ${stats.bestStreak || 0}d) • **Daily Wins:** ${stats.dailyChallengeWins || 0}${topItemLine}`,
    ].join("\n");
}
