import { CORE_ITEMS } from "./items.js";
import { SOLAR_ICONS, hydrateSolarIcons } from "./icons.js";

function getItemDisplayName(id) {
    const match = CORE_ITEMS.find((item) => item.id === id);
    return match ? match.name : id;
}

async function initSummary() {
    hydrateSolarIcons();

    const data = await browser.storage.local.get([
        "current_game",
        "start_time",
        "end_time",
        "session_items",
        "current_game_mode",
        "session_distance",
        "daily_result",
    ]);

    const finds = data.current_game || [];
    const activeItems = data.session_items || CORE_ITEMS;
    const modeName = data.current_game_mode || "Standard";
    const startTimestamp = data.start_time || Date.now();
    const endTimestamp = data.end_time || Date.now();
    const distance = data.session_distance || 0;
    const dailyResult = data.daily_result || null;

    if (finds.length === 0) {
        document.getElementById("share-container").innerHTML =
            "<h1>No session data found. Play a round from the sidebar first!</h1>";
        return;
    }

    // 1. Header & Mode Badge
    const modeBadge = document.getElementById("mode-badge");
    modeBadge.textContent = modeName;
    if (modeName.toLowerCase().includes("daily")) {
        modeBadge.classList.add("is-daily");
    }

    const isBingo = finds.length === CORE_ITEMS.length;
    document.getElementById("summary-headline").textContent = isBingo
        ? "🎉 FULL BINGO! Scavenger Summary"
        : "Round Summary";

    document.getElementById("summary-date").textContent = new Date(endTimestamp).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
    });

    // 2. Stats Pills
    document.getElementById("stat-score").textContent = `${finds.length} / ${CORE_ITEMS.length}`;

    const diffMs = Math.max(0, endTimestamp - startTimestamp);
    const mins = Math.floor(diffMs / 60000);
    const secs = Math.floor((diffMs % 60000) / 1000);
    document.getElementById("stat-time").textContent = `${mins}m ${secs}s`;

    document.getElementById("stat-distance").textContent =
        distance < 1000 ? `${Math.floor(distance)}m` : `${(distance / 1000).toFixed(2)} km`;

    // 3. Daily Country Banner (if applicable)
    if (dailyResult) {
        const banner = document.getElementById("daily-result-banner");
        banner.classList.remove("hidden");

        if (!dailyResult.verified) {
            banner.classList.add("mismatch");
            banner.textContent = `⚠️ Daily Target was ${dailyResult.targetCountry}, but your pins were detected in ${dailyResult.detectedCountry}.`;
        } else if (dailyResult.completed) {
            banner.classList.add("success");
            banner.textContent = `🏆 Daily Country Challenge (${dailyResult.targetCountry}) COMPLETED!`;
        } else {
            banner.classList.add("partial");
            banner.textContent = `🌍 Verified in ${dailyResult.targetCountry} — ${dailyResult.score}/25 toward today's challenge!`;
        }
    }

    // 4. Initialize Offline Vector GeoJSON Map (preferCanvas ensures crisp html2canvas exports)
    const map = L.map("final-map", {
        preferCanvas: true,
        zoomControl: true,
        attributionControl: false,
    }).setView([20, 0], 2);

    await renderOfflineGeoJSON(map, finds, dailyResult, isBingo);

    // 5. Plot Finds on Map & Populate Photo Collage Grid
    const shareGrid = document.getElementById("share-grid");
    const pathPoints = [];
    const foundItemIds = finds.map((f) => f.item);

    finds.forEach((find, index) => {
        const displayName = getItemDisplayName(find.item);

        // Plot Map Pin if coordinates exist
        if (find.coords) {
            const latLng = L.latLng(find.coords.lat, find.coords.lng);
            pathPoints.push(latLng);

            L.circleMarker(latLng, {
                radius: 7,
                fillColor: "#10b981",
                color: "#ffffff",
                weight: 2,
                opacity: 1,
                fillOpacity: 0.95,
            })
                .addTo(map)
                .bindPopup(
                    `<div style="text-align:center; color:#0f172a;">
                        <strong>#${index + 1} ${displayName}</strong><br>
                        ${find.image ? `<img src="${find.image}" width="120" style="border-radius:4px; margin-top:4px;">` : ""}
                    </div>`,
                );
        }

        // Build Collage Card
        const itemDiv = document.createElement("div");
        itemDiv.className = "grid-item";
        itemDiv.innerHTML = `
            <img src="${find.image || ""}" alt="${displayName}">
            <div class="label">${displayName}</div>
        `;
        itemDiv.onclick = () => {
            if (!find.image) return;
            document.getElementById("lightbox-img").src = find.image;
            document.getElementById("lightbox-caption").textContent = displayName;
            document.getElementById("lightbox").classList.remove("hidden");
        };
        shareGrid.appendChild(itemDiv);
    });

    // Draw dashed path connecting finds in order
    if (pathPoints.length > 1) {
        L.polyline(pathPoints, {
            color: "#38bdf8",
            weight: 2.5,
            opacity: 0.85,
            dashArray: "6, 6",
        }).addTo(map);
    }

    document.getElementById("pin-count-label").textContent =
        `${pathPoints.length} location${pathPoints.length === 1 ? "" : "s"} plotted`;

    if (pathPoints.length > 0) {
        const bounds = L.latLngBounds(pathPoints);
        map.fitBounds(bounds.pad(0.5), { maxZoom: 4 });
    }

    // 6. Missed Items Section
    const missingItems = activeItems.filter((itemObj) => !foundItemIds.includes(itemObj.id));
    if (missingItems.length > 0) {
        document.getElementById("missing-section").classList.remove("hidden");
        document.getElementById("missing-title").textContent = `🔍 Items Not Found (${missingItems.length})`;
        document.getElementById("missing-tags").innerHTML = missingItems
            .map((itemObj) => `<span class="missing-tag">${itemObj.name}</span>`)
            .join("");
    }

    setupActionButtons();
}

async function renderOfflineGeoJSON(map, finds, dailyResult, isBingo) {
    try {
        const response = await fetch(browser.runtime.getURL("data/world.geojson"));
        if (!response.ok) throw new Error("world.geojson not found");
        const geojson = await response.json();

        // Determine played country:
        // - Daily Challenge: prefer detectedCountry, fall back to targetCountry
        // - Standard: detect from the first find with coordinates
        let highlightCountryName = dailyResult?.detectedCountry || dailyResult?.targetCountry || null;

        if (!highlightCountryName || highlightCountryName === "Unknown") {
            const firstWithCoords = finds.find((f) => f.coords);
            if (firstWithCoords) {
                highlightCountryName = findCountryInGeoJSON(
                    geojson,
                    firstWithCoords.coords.lng,
                    firstWithCoords.coords.lat,
                );
            }
        }

        const fillColor = isBingo ? "#a7f3d0" : "#bfdbfe";
        const borderColor = isBingo ? "#059669" : "#2563eb";
        const targetLower = highlightCountryName ? highlightCountryName.toLowerCase() : null;

        L.geoJSON(geojson, {
            style: (feature) => {
                const name = (
                    feature.properties?.NAME ||
                    feature.properties?.ADMIN ||
                    feature.properties?.name ||
                    ""
                ).toLowerCase();

                const isTarget =
                    targetLower &&
                    name &&
                    (name === targetLower || name.includes(targetLower) || targetLower.includes(name));

                return {
                    fillColor: isTarget ? fillColor : "#f8fafc",
                    weight: isTarget ? 1.5 : 1,
                    opacity: 1,
                    color: isTarget ? borderColor : "#cbd5e1",
                    fillOpacity: 1,
                };
            },
        }).addTo(map);
    } catch (err) {
        console.warn("Offline world.geojson could not be loaded:", err);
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

    // 2. Coastal / island fallback (~150 km)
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

function setupActionButtons() {
    // Copy PNG to Clipboard
    document.getElementById("copy-share-btn").onclick = async () => {
        const btn = document.getElementById("copy-share-btn");
        const labelSpan = btn.querySelector("span:last-child");
        const originalText = labelSpan.textContent;
        labelSpan.textContent = "Copying...";
        btn.disabled = true;

        try {
            const canvas = await html2canvas(document.getElementById("share-container"), {
                backgroundColor: "#ffffff",
                scale: 1.25,
            });
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);

            labelSpan.textContent = "Copied!";
            btn.style.backgroundColor = "#059669";
            setTimeout(() => {
                labelSpan.textContent = originalText;
                btn.style.backgroundColor = "";
                btn.disabled = false;
            }, 2000);
        } catch (err) {
            console.error("Clipboard copy failed:", err);
            labelSpan.textContent = "Copy Failed";
            setTimeout(() => {
                labelSpan.textContent = originalText;
                btn.disabled = false;
            }, 2000);
        }
    };

    // Navigate to Lifetime Stats & World Map
    document.getElementById("open-stats-btn").onclick = () => {
        browser.tabs.create({ url: browser.runtime.getURL("stats.html") });
    };
}

// Lightbox Close
document.getElementById("lightbox").onclick = () => {
    document.getElementById("lightbox").classList.add("hidden");
};

document.addEventListener("DOMContentLoaded", initSummary);
