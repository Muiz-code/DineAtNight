"use client";

import { useEffect, useState } from "react";
import { onAuthStateChanged, signInWithEmailAndPassword } from "firebase/auth";
import { getAuthClient } from "@/lib/firebase";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Eye, EyeOff } from "lucide-react";
import { logAdminAction } from "@/lib/adminLog";
import { renewAdminSession, safeAdminNext } from "@/lib/adminSessionClient";

/** The admin page that sent us here (proxy.ts adds ?next=), read in the browser only. */
function nextPage(): string {
  return safeAdminNext(new URLSearchParams(window.location.search).get("next"));
}

export default function AdminLoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // True while checking whether Firebase still has this admin signed in
  const [resuming, setResuming] = useState(true);
  const router = useRouter();

  // Usually only the 24h admin cookie has expired while Firebase still has the admin signed
  // in. Then renew the cookie and carry on to the page they wanted, without the form.
  useEffect(() => {
    const auth = getAuthClient();
    if (!auth) {
      const t = setTimeout(() => setResuming(false), 0);
      return () => clearTimeout(t);
    }
    const unsub = onAuthStateChanged(auth, async (user) => {
      unsub();
      if (!user) {
        setResuming(false);
        return;
      }
      const renewed = await renewAdminSession(user);
      if (renewed.ok) {
        router.replace(nextPage());
        return;
      }
      if (renewed.status === 403) {
        // Signed in with an account that isn't (or is no longer) an admin
        await auth.signOut();
        setError("This account doesn't have admin access. Ask the site owner to add you.");
      }
      setResuming(false);
    });
    return () => unsub();
  }, [router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const auth = getAuthClient();
      if (!auth) {
        setError("Auth not available. Please try again in the browser.");
        return;
      }
      const cred = await signInWithEmailAndPassword(auth, email, password);

      // Get the Firebase ID token and send it to the server-side session API.
      // The server verifies the token, checks the email against ADMIN_EMAILS
      // (a server-only env var, never sent to the browser), and sets an httpOnly cookie.
      const idToken = await cred.user.getIdToken();
      const sessionRes = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      });

      if (!sessionRes.ok) {
        await auth.signOut();
        const { error, missing } = await sessionRes.json().catch(() => ({}));
        // Technical detail for whoever fixes it; admins see plain wording
        console.error("[admin login] session failed:", sessionRes.status, error, missing ?? "");
        if (error === "Not authorised") {
          setError("This account doesn't have admin access. Ask the site owner to add you.");
        } else if (error === "Server misconfiguration" || error === "Invalid token") {
          setError("Admin sign-in isn't available right now. Please contact the site developer.");
        } else {
          setError("Sign-in failed. Please try again.");
        }
        return;
      }

      // The session API may have just set the `admin` claim / display name — refresh
      // the token so Firestore rules see it before any admin write.
      const { refreshToken } = await sessionRes.json().catch(() => ({ refreshToken: true }));
      if (refreshToken) {
        await cred.user.getIdToken(true);
        await cred.user.reload();
      }
      await logAdminAction("LOGIN", `Signed in to admin panel`);
      // Back to the page that asked them to sign in (e.g. Coupons), else the dashboard
      router.push(nextPage());
    } catch {
      setError("Invalid email or password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-black flex items-center justify-center px-4">
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: "radial-gradient(ellipse 70% 50% at 50% 40%, rgba(255,255,0,0.04) 0%, transparent 70%)" }}
      />

      <motion.div
        className="relative w-full max-w-sm"
        initial={{ opacity: 0, y: 30 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7 }}
      >
        <div
          className="relative rounded-2xl border p-8"
          style={{
            borderColor: "rgba(255,255,0,0.2)",
            background: "linear-gradient(135deg, #080808, #030303)",
            boxShadow: "0 0 40px rgba(255,255,0,0.06)",
          }}
        >
          <span className="absolute top-0 left-0 w-8 h-8" style={{ borderTop: "2px solid #FFFF00", borderLeft: "2px solid #FFFF00" }} />
          <span className="absolute bottom-0 right-0 w-8 h-8" style={{ borderBottom: "2px solid #FFFF00", borderRight: "2px solid #FFFF00" }} />

          <h1
            className="text-2xl font-bold uppercase tracking-widest mb-1"
            style={{ color: "#FFFF00", textShadow: "0 0 20px rgba(255,255,0,0.5)" }}
          >
            Admin Login
          </h1>
          <p className="text-gray-600 text-xs mb-8 tracking-wide">Dine At Night — restricted area</p>

          {resuming ? (
            <div className="flex items-center gap-3 py-6 text-sm text-gray-400" role="status">
              <span className="w-5 h-5 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
              Signing you back in…
            </div>
          ) : (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-[10px] text-gray-600 uppercase tracking-widest mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                placeholder="admin@dineatnight.com"
                className="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
              />
            </div>
            <div>
              <label className="block text-[10px] text-gray-600 uppercase tracking-widest mb-1.5">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="w-full pl-4 pr-12 py-3 bg-white/5 border border-white/10 rounded-lg text-white text-sm focus:outline-none focus:border-[#FFFF00] transition-all placeholder:text-gray-700"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-4 text-gray-500 hover:text-[#FFFF00] transition-colors"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {error && (
              <p className="text-[#FF3333] text-xs text-center" style={{ textShadow: "0 0 8px rgba(255,51,51,0.5)" }}>
                {error}
              </p>
            )}

            <motion.button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 rounded-full font-bold uppercase tracking-widest text-sm mt-2"
              style={{
                background: loading ? "transparent" : "#FFFF00",
                color: loading ? "#FFFF00" : "#000",
                border: "2px solid #FFFF00",
                boxShadow: loading ? "0 0 15px rgba(255,255,0,0.2)" : "0 0 25px rgba(255,255,0,0.4)",
              }}
              whileHover={!loading ? { scale: 1.02 } : {}}
              whileTap={!loading ? { scale: 0.97 } : {}}
            >
              {loading ? (
                <span className="flex items-center justify-center gap-3">
                  <span className="w-4 h-4 border-2 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
                  Signing in…
                </span>
              ) : "Sign In"}
            </motion.button>
          </form>
          )}
        </div>
      </motion.div>
    </div>
  );
}
