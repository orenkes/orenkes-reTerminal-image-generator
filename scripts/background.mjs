import { fetchOpenAiBackground } from "./openai-background.mjs";
import { fetchUnsplashBackground } from "./unsplash.mjs";

/**
 * Background provider router.
 * BACKGROUND_PROVIDER=unsplash | openai | gradient
 * Default: unsplash (existing behavior).
 */
export function getBackgroundProvider() {
  return String(process.env.BACKGROUND_PROVIDER || "unsplash").toLowerCase();
}

export async function fetchBackground(args) {
  const provider = getBackgroundProvider();

  async function gradientFallback(reason, sourceProvider) {
    const { pickThemeFromWeather } = await import("./background-theme.mjs");
    return {
      source: "gradient-fallback",
      provider: sourceProvider,
      localPath: null,
      imageUrl: null,
      theme: pickThemeFromWeather(args.weather),
      reason
    };
  }

  if (provider === "gradient") {
    return gradientFallback("gradient provider selected", "gradient");
  }

  if (provider === "openai") {
    let lastReason = "openai failed or skipped";
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const result = await fetchOpenAiBackground({
          ...args,
          locationName: args.locationName || process.env.LOCATION_NAME
        });
        if (result.localPath) return result;
        lastReason = result.reason || "openai returned no image file";
        console.warn(`OpenAI background (attempt ${attempt}): ${lastReason}`);
        break;
      } catch (error) {
        lastReason = error?.message || String(error);
        console.warn(`OpenAI background failed (attempt ${attempt}):`, lastReason);
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 2500));
        }
      }
    }

    const fallback = process.env.BACKGROUND_FALLBACK || "unsplash";
    if (fallback === "unsplash" && process.env.UNSPLASH_ACCESS_KEY) {
      try {
        console.warn("Falling back to Unsplash");
        return await fetchUnsplashBackground(args);
      } catch (error) {
        console.warn("Unsplash fallback failed, using gradient:", error?.message || error);
      }
    }

    return gradientFallback(lastReason, "openai");
  }

  try {
    return await fetchUnsplashBackground(args);
  } catch (error) {
    console.warn("Unsplash background failed, using gradient:", error?.message || error);
    return gradientFallback("unsplash failed", "unsplash");
  }
}
