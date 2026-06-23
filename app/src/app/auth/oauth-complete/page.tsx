"use client";

import { useEffect, useState } from "react";

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        background: "#15171d",
        border: "1px solid #2c313c",
        borderRadius: 20,
        padding: "40px 32px",
        textAlign: "center",
        maxWidth: 420,
        width: "100%",
        boxShadow: "0 20px 45px rgba(12,13,19,0.45)",
        display: "flex",
        flexDirection: "column",
        gap: 24,
        alignItems: "center",
      }}
    >
      {children}
    </div>
  );
}

function SuccessIcon() {
  return (
    <div
      style={{
        width: 60,
        height: 60,
        borderRadius: "50%",
        background: "rgba(98, 213, 128, 0.08)",
        border: "1px solid rgba(98, 213, 128, 0.35)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <svg viewBox="0 0 24 24" width={28} height={28} fill="#62d580" aria-hidden="true">
        <path d="M9.5 16.5l-4-4 1.41-1.41L9.5 13.67l7.59-7.59L18.5 7.5l-9 9z" />
      </svg>
    </div>
  );
}

function ErrorIcon() {
  return (
    <div
      style={{
        width: 60,
        height: 60,
        borderRadius: "50%",
        background: "rgba(255, 107, 107, 0.1)",
        border: "1px solid rgba(255, 107, 107, 0.4)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <svg viewBox="0 0 24 24" width={28} height={28} fill="#ff6b6b" aria-hidden="true">
        <path d="M12 7a1.5 1.5 0 011.5 1.5v3a1.5 1.5 0 11-3 0v-3A1.5 1.5 0 0112 7zm0 9a1.75 1.75 0 100 3.5 1.75 1.75 0 000-3.5z" />
      </svg>
    </div>
  );
}

export default function OAuthCompletePage() {
  const [status, setStatus] = useState<"success" | "error">("success");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = new URLSearchParams(window.location.search);
    if (search.get("status") === "error") {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    if (status !== "success" || typeof window === "undefined") return;
    const timer = setTimeout(() => {
      window.close();
    }, 600);
    return () => clearTimeout(timer);
  }, [status]);

  const title = status === "success" ? "Signed in to Nexora" : "Authentication failed";
  const description =
    status === "success"
      ? "You can return to the app. If this tab doesn't close automatically, tap below."
      : "Please return to Nexora and start the sign-in again. If the problem continues, check your connection.";
  const actionLabel = status === "success" ? "Close this tab" : "Try again";
  const action = () => {
    if (status === "success") {
      window.close();
    } else {
      window.location.href = "/login";
    }
  };

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0e0f13",
        padding: "24px 16px",
        color: "#e8eaf0",
        fontFamily: 'var(--font-manrope, system-ui, sans-serif)',
      }}
    >
      <Card>
        {status === "success" ? <SuccessIcon /> : <ErrorIcon />}
        <div>
          <h1
            style={{
              margin: "0 0 12px",
              fontSize: 24,
              letterSpacing: "-0.01em",
              fontFamily: 'var(--font-space-grotesk, var(--font-manrope, system-ui, sans-serif))',
            }}
          >
            {title}
          </h1>
          <p
            style={{
              margin: 0,
              color: "#9aa1ad",
              fontSize: 15,
              lineHeight: 1.5,
            }}
          >
            {description}
          </p>
        </div>
        <button
          type="button"
          onClick={action}
          style={{
            appearance: "none",
            border: "none",
            borderRadius: 999,
            background:
              status === "success"
                ? "linear-gradient(135deg, #7549ff, #8a61ff)"
                : "linear-gradient(135deg, #ff6b6b, #ff8c69)",
            color: "#ffffff",
            padding: "12px 24px",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
            transition: "transform 0.18s ease",
          }}
        >
          {actionLabel}
        </button>
      </Card>
    </div>
  );
}
