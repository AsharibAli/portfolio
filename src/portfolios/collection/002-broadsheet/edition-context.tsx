"use client";

import { createContext, useContext } from "react";

import type { Edition, PageId } from "./edition";

/** Briefs circled in red pencil after following a classified ad to B1. */
export interface Mark {
  /** The skill whose ad sent the reader here. */
  skill: string;
  tags: string[];
  projectIds: string[];
}

export interface EditionApi {
  edition: Edition;
  page: PageId;
  /** Turn to a page (and optionally scroll to an anchor printed on it). */
  turnTo: (page: PageId, anchor?: string | null) => void;
  mark: Mark | null;
  setMark: (mark: Mark | null) => void;
}

export const EditionContext = createContext<EditionApi | null>(null);

export function useEdition(): EditionApi {
  const api = useContext(EditionContext);
  if (!api) throw new Error("useEdition() must be used inside the Broadsheet.");
  return api;
}
