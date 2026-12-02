import { create } from "zustand";
import { clearTokens, fetchMe, loadTokens } from "@/api";
import type { User } from "@/api";
import type { NewJobPrefill } from "@/features/jobs/NewJobModal";
import type { GithubNotice } from "@/features/auth/Onboarding";

export type ThemeMode = "light" | "dark";

// Client state, including the signed-in user. Server data lives in React Query.
interface AppState {
  theme: ThemeMode;
  user: User | null;
  checkingSession: boolean;
  notice: GithubNotice | null;
  onboardingDismissed: boolean;
  newJobOpen: boolean;
  newJobPrefill: NewJobPrefill | undefined;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
  setUser: (user: User | null) => void;
  refreshUser: () => Promise<void>;
  setCheckingSession: (checking: boolean) => void;
  setNotice: (notice: GithubNotice | null) => void;
  setOnboardingDismissed: (dismissed: boolean) => void;
  openNewJobModal: (prefill?: NewJobPrefill) => void;
  closeNewJobModal: () => void;
  clearSession: () => void;
}

function initialTheme(): ThemeMode {
  if (typeof window === "undefined") return "light";
  return localStorage.getItem("autopr_theme") === "dark" ? "dark" : "light";
}

export const useAppStore = create<AppState>((set) => ({
  theme: initialTheme(),
  user: null,
  checkingSession: typeof window !== "undefined" ? Boolean(loadTokens()) : false,
  notice: null,
  onboardingDismissed: false,
  newJobOpen: false,
  newJobPrefill: undefined,
  setTheme: (next) => set({ theme: next }),
  toggleTheme: () =>
    set((state) => ({ theme: state.theme === "dark" ? "light" : "dark" })),
  setUser: (user) => set({ user }),
  refreshUser: async () => {
    const tokens = loadTokens();
    if (!tokens) return;
    try {
      set({ user: await fetchMe(tokens.access) });
    } catch {
      // Keep the current user.
    }
  },
  setCheckingSession: (checkingSession) => set({ checkingSession }),
  setNotice: (notice) => set({ notice }),
  setOnboardingDismissed: (onboardingDismissed) => set({ onboardingDismissed }),
  openNewJobModal: (prefill) =>
    set({ newJobOpen: true, newJobPrefill: prefill }),
  closeNewJobModal: () => set({ newJobOpen: false }),
  clearSession: () => {
    clearTokens();
    set({
      user: null,
      notice: null,
      onboardingDismissed: false,
      newJobOpen: false,
      newJobPrefill: undefined,
    });
  },
}));

export function useIsLoggedIn(): boolean {
  return useAppStore((s) => s.user !== null);
}

/** For console screens, which App renders only after sign-in. */
export function useSignedInUser(): User {
  const user = useAppStore((s) => s.user);
  if (!user) throw new Error("useSignedInUser() called without a signed-in user");
  return user;
}
