"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Eye, EyeOff, Lock, Mail } from "lucide-react";

const inputClass =
  "w-full rounded-xl border border-[var(--border)] bg-white px-3.5 py-2.5 text-sm text-[var(--navy)] outline-none placeholder:text-gray-400 focus:border-[var(--primary)]";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("admin@edufusion.edu");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Login failed.");
        return;
      }
      const next = new URLSearchParams(window.location.search).get("next") ?? "/";
      router.replace(next.startsWith("/") && !next.startsWith("//") ? next : "/");
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--app-bg)] px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--navy)] text-white">
            <BookOpen size={24} />
          </div>
          <div>
            <p className="text-lg font-semibold text-[var(--navy)]">EduFusion</p>
            <p className="text-xs text-[var(--muted)]">School Management &amp; LMS</p>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-3xl border border-[var(--border)] bg-white p-7 shadow-[var(--shadow)]"
        >
          <h1 className="text-xl font-semibold text-[var(--navy)]">Sign in</h1>
          <p className="mb-5 mt-1 text-sm text-[var(--muted)]">Access the admin dashboard.</p>

          <label className="mb-1.5 block text-xs font-medium text-[var(--muted)]" htmlFor="email">
            Email
          </label>
          <div className="relative mb-4">
            <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={`${inputClass} pl-10`}
              placeholder="admin@edufusion.edu"
            />
          </div>

          <label className="mb-1.5 block text-xs font-medium text-[var(--muted)]" htmlFor="password">
            Password
          </label>
          <div className="relative mb-5">
            <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={`${inputClass} pl-10 pr-10`}
              placeholder="••••••••"
            />
            <button
              type="button"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-gray-400 transition hover:text-[var(--navy)]"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>

          {error ? (
            <p className="mb-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-[var(--error)]">{error}</p>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-xl bg-[var(--navy)] py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-[var(--muted)]">
          Demo credentials: <span className="font-medium">admin@edufusion.edu</span> /{" "}
          <span className="font-medium">password123</span>
        </p>
      </div>
    </main>
  );
}