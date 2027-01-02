import React, { useEffect, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Loader2, ShieldCheck } from "lucide-react";

// Renders the Turnstile challenge for the public forms. It reports a token through
// onToken ("" when the challenge has not been passed), which the form sends with
// its submission so the server can verify the sender is a person.

const SCRIPT_ID = "cf-turnstile-script";
let configPromise = null;

function loadScript() {
  return new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    let el = document.getElementById(SCRIPT_ID);
    if (!el) {
      el = document.createElement("script");
      el.id = SCRIPT_ID;
      el.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      el.async = true;
      el.defer = true;
      document.head.appendChild(el);
    }
    el.addEventListener("load", () => resolve(window.turnstile));
    el.addEventListener("error", () =>
      reject(new Error("Verification script failed to load")),
    );
  });
}

function loadConfig() {
  if (!configPromise) {
    configPromise = base44.functions
      .invoke("getHumanCheckConfig", {})
      .then((res) => res.data || {})
      .catch(() => ({}));
  }
  return configPromise;
}

export default function HumanCheck({ onToken, className = "" }) {
  const holder = useRef(null);
  const widgetId = useRef(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [status, setStatus] = useState("loading");

  useEffect(() => {
    let cancelled = false;
    let turnstile = null;

    (async () => {
      const config = await loadConfig();
      const siteKey = config?.site_key;
      if (!siteKey) {
        if (!cancelled) setStatus("unavailable");
        return;
      }
      try {
        turnstile = await loadScript();
        if (cancelled || !holder.current || !turnstile) return;
        widgetId.current = turnstile.render(holder.current, {
          sitekey: siteKey,
          theme: "auto",
          callback: (token) => onTokenRef.current?.(token || ""),
          "expired-callback": () => onTokenRef.current?.(""),
          "error-callback": () => onTokenRef.current?.(""),
        });
        setStatus("ready");
      } catch (_e) {
        if (!cancelled) setStatus("unavailable");
      }
    })();

    return () => {
      cancelled = true;
      try {
        if (turnstile && widgetId.current) turnstile.remove(widgetId.current);
      } catch (_e) {
        /* widget already gone */
      }
      widgetId.current = null;
    };
  }, []);

  if (status === "unavailable") {
    return (
      <p className={`text-xs font-sans text-muted-foreground ${className}`}>
        Human verification isn&apos;t available right now — please try again
        shortly, or email us at beta@rallypack.tech.
      </p>
    );
  }

  return (
    <div className={className}>
      <div ref={holder} />
      {status === "loading" && (
        <p className="flex items-center gap-2 text-xs font-sans text-muted-foreground">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading verification…
        </p>
      )}
      {status === "ready" && (
        <p className="flex items-center gap-1.5 text-xs font-sans text-muted-foreground mt-1">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          Confirms you&apos;re a person, not a script.
        </p>
      )}
    </div>
  );
}