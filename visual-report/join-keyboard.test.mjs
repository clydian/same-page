import { registerJoinKeyboardTests } from "./join-keyboard-cases.mjs";

// Blocking: the share link and both join dialogs must remain usable with a keyboard.
registerJoinKeyboardTests([["invite", 390, 844], ["library", 390, 844]]);
