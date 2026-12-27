import { useQueryClient } from "@tanstack/react-query";
import {
  createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode,
} from "react";
import { AuthSession } from "./session";

const AuthContext = createContext<AuthSession | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const cache = useQueryClient();
  const [session] = useState(() => new AuthSession(cache));
  useEffect(() => session.start(), [session]);
  return <AuthContext.Provider value={session}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const session = useContext(AuthContext);
  if (!session) throw new Error("useAuth requires AuthProvider");
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  return {
    ...state,
    login: session.login,
    googleLogin: session.googleLogin,
    logout: session.logout,
    request: session.request,
  };
}
