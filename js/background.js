// js/background.js

// 1. Handshake / First-Install Initialization
browser.runtime.onInstalled.addListener(async () => {
    await browser.storage.local.set({ isInitialized: true });
    console.log("Street View Bingo initialized.");
});

// 2. Screenshot + Active Tab URL Capture (Google Maps Guarded)
browser.runtime.onMessage.addListener(async (request) => {
    if (request.action === "take_screenshot") {
        try {
            const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
            if (!activeTab || !activeTab.url) {
                return { success: false, reason: "NOT_GOOGLE_MAPS" };
            }

            // Ensure the active tab is actually Google Maps
            const isGoogleMaps = /^https:\/\/(www\.)?google\.[a-z.]+\/maps/i.test(activeTab.url);
            if (!isGoogleMaps) {
                return { success: false, reason: "NOT_GOOGLE_MAPS" };
            }

            const captureMethod = browser.tabs.captureTab || browser.tabs.captureVisibleTab;
            const image = await captureMethod(activeTab.id, { format: "jpeg", quality: 35 });

            return {
                success: true,
                image,
                url: activeTab.url,
            };
        } catch (err) {
            console.error("Capture failed in background:", err);
            return { success: false, reason: "CAPTURE_ERROR", error: err.message };
        }
    }
});
