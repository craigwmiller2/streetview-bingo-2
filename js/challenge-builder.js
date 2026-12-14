// js/challenge-builder.js

const urlInput = document.getElementById("url-input");
const autoLookupChk = document.getElementById("auto-lookup-chk");
const parseBtn = document.getElementById("parse-btn");
const statusText = document.getElementById("status-text");
const previewCard = document.getElementById("preview-card");
const previewTbody = document.getElementById("preview-tbody");
const codeOutput = document.getElementById("code-output");
const copyCodeBtn = document.getElementById("copy-code-btn");

let entries = [];
let cachedGeoJson = null;

// Common country -> flag lookup + automatic ISO fallback
const COUNTRY_FLAGS = {
    "United Kingdom": "🇬🇧",
    "United States": "🇺🇸",
    "United States of America": "🇺🇸",
    Japan: "🇯🇵",
    France: "🇫🇷",
    Germany: "🇩🇪",
    Italy: "🇮🇹",
    Spain: "🇪🇸",
    Norway: "🇳🇴",
    Sweden: "🇸🇪",
    Finland: "🇫🇮",
    Denmark: "🇩🇰",
    Iceland: "🇮🇸",
    Ireland: "🇮🇪",
    Netherlands: "🇳🇱",
    Belgium: "🇧🇪",
    Switzerland: "🇨🇭",
    Austria: "🇦🇹",
    Portugal: "🇵🇹",
    Greece: "🇬🇷",
    Poland: "🇵🇱",
    Czechia: "🇨🇿",
    Australia: "🇦🇺",
    "New Zealand": "🇳🇿",
    Canada: "🇨🇦",
    Brazil: "🇧🇷",
    Argentina: "🇦🇷",
    Chile: "🇨🇱",
    Peru: "🇵🇪",
    Colombia: "🇨🇴",
    Mexico: "🇲🇽",
    "South Africa": "🇿🇦",
    Kenya: "🇰🇪",
    "South Korea": "🇰🇷",
    Taiwan: "🇹🇼",
    Thailand: "🇹🇭",
    Vietnam: "🇻🇳",
    Malaysia: "🇲🇾",
    Singapore: "🇸🇬",
    Indonesia: "🇮🇩",
    Philippines: "🇵🇭",
    India: "🇮🇳",
    Turkey: "🇹🇷",
};

function isoToFlagEmoji(isoCode) {
    if (!isoCode || isoCode.length !== 2) return "🌍";
    const codePoints = isoCode
        .toUpperCase()
        .split("")
        .map((char) => 127397 + char.charCodeAt(0));
    return String.fromCodePoint(...codePoints);
}

function parseStreetViewLine(rawLine) {
    const [urlPart, customSpotPart] = rawLine.split("|").map((s) => s.trim());
    if (!urlPart) return null;

    // Extract @lat,lng
    const coordMatch = urlPart.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (!coordMatch) return null;

    const lat = parseFloat(coordMatch[1]);
    const lng = parseFloat(coordMatch[2]);

    // Extract heading (e.g., 280.24h)
    const headingMatch = urlPart.match(/,(\d+(?:\.\d+)?)h/);
    const heading = headingMatch ? Math.round(parseFloat(headingMatch[1]) * 100) / 100 : 0;

    // Extract exact Street View panorama ID (!1s...)
    const panoMatch = urlPart.match(/!1s([^!]+)/);
    const panoid = panoMatch ? panoMatch[1] : "";

    return {
        country: "",
        flag: "🌍",
        spotName: customSpotPart || "",
        lat,
        lng,
        heading,
        panoid,
    };
}

async function loadLocalGeoJson() {
    if (cachedGeoJson) return cachedGeoJson;
    try {
        const res = await fetch(browser.runtime.getURL("data/world.geojson"));
        if (res.ok) cachedGeoJson = await res.json();
    } catch (_) {}
    return cachedGeoJson;
}

function findCountryInGeoJSON(geojson, lng, lat) {
    if (!geojson) return null;

    for (const feature of geojson.features || []) {
        const geom = feature.geometry;
        if (!geom) continue;
        const polygons =
            geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
        for (const poly of polygons) {
            if (pointInRing([lng, lat], poly[0])) {
                return {
                    name: feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.name || "",
                    iso: feature.properties?.ISO_A2 || "",
                };
            }
        }
    }

    // Coastal / island fallback (~150 km)
    let closest = null;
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
                    closest = {
                        name: feature.properties?.NAME || feature.properties?.ADMIN || feature.properties?.name || "",
                        iso: feature.properties?.ISO_A2 || "",
                    };
                }
            }
        }
    }
    return closest;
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

async function reverseGeocodePlace(lat, lng) {
    try {
        const resp = await fetch(
            `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=14&accept-language=en`,
            { headers: { "User-Agent": "StreetViewBingoBuilder/1.0" } },
        );
        const data = await resp.json();
        const addr = data?.address || {};
        const locality =
            addr.suburb || addr.neighbourhood || addr.town || addr.city || addr.village || addr.county || "";
        const road = addr.road || "";
        const spotName = road && locality ? `${road}, ${locality}` : locality || road || "";
        return {
            country: addr.country || "",
            countryCode: addr.country_code || "",
            spotName,
        };
    } catch (_) {
        return null;
    }
}

parseBtn.addEventListener("click", async () => {
    const lines = urlInput.value
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

    const parsed = lines.map(parseStreetViewLine).filter(Boolean);
    if (parsed.length === 0) {
        statusText.textContent = "No valid Google Maps @lat,lng URLs found.";
        return;
    }

    parseBtn.disabled = true;
    entries = parsed;
    const geojson = await loadLocalGeoJson();

    if (autoLookupChk.checked) {
        for (let i = 0; i < entries.length; i++) {
            statusText.textContent = `Looking up location ${i + 1} of ${entries.length}...`;
            const item = entries[i];

            // 1. Offline GeoJSON country match
            const geoMatch = findCountryInGeoJSON(geojson, item.lng, item.lat);
            if (geoMatch?.name) {
                item.country = geoMatch.name;
                item.flag = COUNTRY_FLAGS[geoMatch.name] || isoToFlagEmoji(geoMatch.iso);
            }

            // 2. Nominatim lookup for city/street name (respecting 1 req/sec rate limit)
            const place = await reverseGeocodePlace(item.lat, item.lng);
            if (place) {
                if (!item.country && place.country) item.country = place.country;
                if (item.flag === "🌍" && place.countryCode) {
                    item.flag = isoToFlagEmoji(place.countryCode);
                }
                if (!item.spotName && place.spotName) {
                    item.spotName = place.spotName;
                }
            }

            if (i < entries.length - 1) {
                await new Promise((r) => setTimeout(r, 1050));
            }
        }
    }

    statusText.textContent = `Parsed ${entries.length} location${entries.length === 1 ? "" : "s"}.`;
    parseBtn.disabled = false;
    renderPreview();
});

function renderPreview() {
    previewCard.style.display = "block";
    previewTbody.innerHTML = "";

    entries.forEach((entry, idx) => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
            <td><input class="flag-input" data-idx="${idx}" data-field="flag" value="${entry.flag}"></td>
            <td><input data-idx="${idx}" data-field="country" value="${entry.country}"></td>
            <td><input data-idx="${idx}" data-field="spotName" value="${entry.spotName}"></td>
            <td><input type="number" step="any" data-idx="${idx}" data-field="lat" value="${entry.lat}"></td>
            <td><input type="number" step="any" data-idx="${idx}" data-field="lng" value="${entry.lng}"></td>
            <td><input type="number" step="any" data-idx="${idx}" data-field="heading" value="${entry.heading}"></td>
        `;
        previewTbody.appendChild(tr);
    });

    previewTbody.querySelectorAll("input").forEach((input) => {
        input.addEventListener("input", (e) => {
            const idx = Number(e.target.dataset.idx);
            const field = e.target.dataset.field;
            const val = e.target.type === "number" ? parseFloat(e.target.value) || 0 : e.target.value;
            entries[idx][field] = val;
            updateCodeBlock();
        });
    });

    updateCodeBlock();
}

function updateCodeBlock() {
    const formatted = entries
        .map(
            (e) => `    {
        country: ${JSON.stringify(e.country || "Unknown")},
        flag: ${JSON.stringify(e.flag || "🌍")},
        spotName: ${JSON.stringify(e.spotName || "Starting Spot")},
        lat: ${e.lat},
        lng: ${e.lng},
        heading: ${e.heading},${e.panoid ? `\n        panoid: ${JSON.stringify(e.panoid)},` : ""}
    },`,
        )
        .join("\n");

    codeOutput.textContent = formatted;
}

copyCodeBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(codeOutput.textContent);
    const orig = copyCodeBtn.textContent;
    copyCodeBtn.textContent = "Copied!";
    setTimeout(() => (copyCodeBtn.textContent = orig), 1800);
});
