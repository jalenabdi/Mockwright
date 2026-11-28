const PRESENCE_KEY = "mockwright.presence";

export function readPresencePreference(): boolean {
  try {
    return localStorage.getItem(PRESENCE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function savePresencePreference(enabled: boolean): void {
  try {
    localStorage.setItem(PRESENCE_KEY, String(enabled));
  } catch {
    // The current interview still uses the selected preference.
  }
}

function interviewKey(interviewId: number): string {
  return `${PRESENCE_KEY}.disabled.${interviewId}`;
}

export function readInterviewPresence(interviewId: number, preference = readPresencePreference()): boolean {
  try {
    return preference && localStorage.getItem(interviewKey(interviewId)) !== "true";
  } catch {
    return preference;
  }
}

export function disableInterviewPresence(interviewId: number): void {
  try {
    localStorage.setItem(interviewKey(interviewId), "true");
  } catch {
    // Tracking still stops for the current page.
  }
}
