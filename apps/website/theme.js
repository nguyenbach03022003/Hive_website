const THEME_STORAGE_KEY = "hive-web-theme";
const THEME_META_SELECTOR = 'meta[name="theme-color"]';
const DARK_THEME_COLOR = "#101418";
const LIGHT_THEME_COLOR = "#f8f9fa";

function readStoredTheme() {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "dark" || value === "light" ? value : null;
  } catch {
    return null;
  }
}

function detectPreferredTheme() {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveTheme() {
  return readStoredTheme() || detectPreferredTheme();
}

function syncThemeUI(theme) {
  const toggle = document.querySelector("[data-theme-toggle]");
  if (toggle) {
    const nextMode = theme === "dark" ? "light" : "dark";
    const title = `Switch to ${nextMode} mode`;
    toggle.dataset.themeLabel = nextMode;
    toggle.setAttribute("aria-label", title);
    toggle.setAttribute("title", title);
  }

  const themeMeta = document.querySelector(THEME_META_SELECTOR);
  if (themeMeta) {
    themeMeta.setAttribute("content", theme === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
  }
}

function applyTheme(theme, persist = false) {
  document.documentElement.dataset.theme = theme;
  syncThemeUI(theme);
  if (!persist) return theme;

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {}
  return theme;
}

function toggleTheme() {
  const currentTheme = document.documentElement.dataset.theme || resolveTheme();
  const nextTheme = currentTheme === "dark" ? "light" : "dark";
  return applyTheme(nextTheme, true);
}

function setupThemeToggle() {
  document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
    toggleTheme();
  });
}

function setupSystemThemeSync() {
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!media?.addEventListener) return;
  media.addEventListener("change", (event) => {
    if (readStoredTheme()) return;
    applyTheme(event.matches ? "dark" : "light");
  });
}

applyTheme(resolveTheme());
setupThemeToggle();
setupSystemThemeSync();

window.HiveWebTheme = {
  applyTheme,
  toggleTheme,
  resolveTheme,
};
