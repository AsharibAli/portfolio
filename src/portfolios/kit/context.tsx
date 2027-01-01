"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { ResumeData } from "@/lib/data";

import { buildProfile, type Profile } from "./profile";

const ProfileContext = createContext<Profile | null>(null);

interface ProfileProviderProps {
  /** Raw resume JSON, loaded on the server by the portfolios layout. */
  data: ResumeData;
  /**
   * Reference date (YYYY-MM-DD) chosen on the server. Durations, "Present"
   * and the computed age are derived from it, so server and client always
   * agree — never substitute the client clock here.
   */
  now: string;
  children: ReactNode;
}

export function ProfileProvider({ data, now, children }: ProfileProviderProps) {
  const profile = useMemo(() => buildProfile(data, new Date(`${now}T00:00:00Z`)), [data, now]);
  return <ProfileContext.Provider value={profile}>{children}</ProfileContext.Provider>;
}

/** The normalized profile every portfolio renders from. */
export function useProfile(): Profile {
  const profile = useContext(ProfileContext);
  if (!profile) {
    throw new Error("useProfile() must be called inside <ProfileProvider> — portfolio routes provide it.");
  }
  return profile;
}
