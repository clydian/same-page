import type { DiagnosticReport } from "../../shared/diagnostic-report";
import { subscribeDiagnosticReset } from "./diagnostics";

// One in-memory snapshot, only attached to feedback the user chooses to send.
// Neither the URL (which may carry an invitation) nor owner/drive IDs belong here.
export type StartupFacts = NonNullable<DiagnosticReport["startup"]>;
let snapshot: StartupFacts | undefined;
export function rememberStartup(facts: StartupFacts) { snapshot = facts; }
export function currentStartup() { return snapshot; }
subscribeDiagnosticReset(() => { snapshot = undefined; });
