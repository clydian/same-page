// Suppress repeat suggestions in tabs sharing this origin. A new native
// install offer can supersede an earlier app launch, never an explicit ×.
export function canSuggestInstall() {
  try {
    return localStorage.getItem("install-dismissed") !== "yes" && localStorage.getItem("install-app-seen") !== "yes";
  } catch { return false; }
}

export function rememberAppSeen(seen: boolean) {
  try {
    if (seen) localStorage.setItem("install-app-seen", "yes");
    else localStorage.removeItem("install-app-seen");
  } catch { /* Browser storage is optional. */ }
}

export function dismissInstallSuggestion() {
  try { localStorage.setItem("install-dismissed", "yes"); } catch { /* Still dismissed for this visit. */ }
}
