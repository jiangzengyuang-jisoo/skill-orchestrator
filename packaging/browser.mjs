import { chromium } from "playwright-core";
import { existsSync } from "node:fs";

export async function launch() {
  const executablePath = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find((p) => existsSync(p));
  if (!executablePath) throw Error("BROWSER_MISSING");
  return chromium.launch({
    executablePath,
    chromiumSandbox: true,
    headless: true,
    args: [
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--disable-features=WebRtcHideLocalIpsWithMdns",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
}
