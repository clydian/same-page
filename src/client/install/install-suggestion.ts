// A painted score qualifies this tab. Only dismissal follows the browser across visits.
export function rememberScoreRead() {
  try { sessionStorage.setItem("install-score-read", "yes"); } catch { /* Optional hint. */ }
}

export function canSuggestInstall() {
  try {
    return sessionStorage.getItem("install-score-read") === "yes" && localStorage.getItem("install-dismissed") !== "yes";
  } catch { return false; }
}

export function dismissInstallSuggestion() {
  try { localStorage.setItem("install-dismissed", "yes"); } catch { /* Still dismissed for this visit. */ }
}
