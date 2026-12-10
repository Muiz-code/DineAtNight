/**
 * Report alerts on a gate agent's phone, browser side (server: lib/scanPush.ts,
 * the worker that shows them: public/sw.js). Plus the chime the scanner plays
 * when an answer arrives while it's open.
 */

export type AlertState =
  | "unsupported" // this browser can't get alerts
  | "needs-install" // iPhone/iPad in Safari: only a Home Screen app can get them
  | "denied" // the agent blocked notifications for the site
  | "unavailable" // alerts aren't set up on the server yet
  | "off"
  | "on";

const isIos = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

const supported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function registration(): Promise<ServiceWorkerRegistration> {
  return (await navigator.serviceWorker.getRegistration("/scan")) ?? navigator.serviceWorker.register("/sw.js", { scope: "/scan" });
}

/** Where this phone stands, without asking the agent anything. */
export async function alertState(): Promise<AlertState> {
  if (typeof window === "undefined") return "unsupported";
  if (isIos() && !isStandalone()) return "needs-install";
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  try {
    const reg = await navigator.serviceWorker.getRegistration("/scan");
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Thrown with words the agent can read. */
export class AlertError extends Error {}

/**
 * Asks for permission (must run from a tap), subscribes this phone and saves
 * it for the agent. Resolves to the new state.
 */
export async function enableAlerts(): Promise<AlertState> {
  const now = await alertState();
  if (now === "needs-install" || now === "unsupported") return now;
  const keyRes = await fetch("/api/scan/push", { cache: "no-store" });
  if (keyRes.status === 401) throw new AlertError("Your session has ended. Log in again.");
  const { publicKey } = (await keyRes.json().catch(() => ({}))) as { publicKey?: string | null };
  if (!publicKey) return "unavailable";

  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";

  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });

  const res = await fetch("/api/scan/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: sub.toJSON() }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    console.error("[agentPush] saving the subscription failed, status", res.status);
    throw new AlertError(data?.error ?? "Couldn't switch alerts on. Try again.");
  }
  return "on";
}

/** Stops alerts on this phone. */
export async function disableAlerts(): Promise<AlertState> {
  try {
    const reg = await navigator.serviceWorker.getRegistration("/scan");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch("/api/scan/push", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch (err) {
    console.error("[agentPush] switching alerts off failed", err);
  }
  return "off";
}

/** Stops this phone's alerts locally when the agent logs out (the server clears them too). */
export async function forgetAlerts(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/scan");
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  } catch {}
}

/* ── Chime ──────────────────────────────────────────────────────────────── */

let audio: AudioContext | null = null;

/**
 * Phones only allow sound after a tap on the page. Call once: the first tap
 * anywhere on the scanner unlocks the chime for the rest of the visit.
 */
export function unlockChimeOnFirstTap(): () => void {
  const unlock = () => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      audio ??= new Ctx();
      void audio.resume();
      // A silent blip finishes the unlock on iPhone
      const buf = audio.createBuffer(1, 1, 22050);
      const src = audio.createBufferSource();
      src.buffer = buf;
      src.connect(audio.destination);
      src.start(0);
    } catch {}
  };
  document.addEventListener("pointerdown", unlock, { once: true, capture: true });
  return () => document.removeEventListener("pointerdown", unlock, { capture: true });
}

/** Two rising notes: an admin answered. Silent until the agent has tapped the page once. */
export function playAnswerChime(resolved = false) {
  try {
    if (!audio || audio.state !== "running") return;
    const notes = resolved ? [660, 880, 1320] : [784, 1175];
    notes.forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = audio!.currentTime + i * 0.15;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t);
      osc.stop(t + 0.24);
    });
  } catch {}
}
