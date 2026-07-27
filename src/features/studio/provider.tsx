"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { AppDocument } from "@/core/domain/schema";
import {
  createStudioStore,
  summarizeChanges,
  type PricingTables,
  type StudioState,
  type StudioStore,
} from "./store";

const StudioContext = createContext<StudioStore | null>(null);

export interface StudioProviderProps {
  document: AppDocument | null;
  tables: PricingTables;
  children: React.ReactNode;
}

export function StudioProvider({ document, tables, children }: StudioProviderProps) {
  // The store outlives every render but is never itself rendered, so it is
  // created once through lazy state rather than a ref read during render.
  const [store] = useState(() => createStudioStore({ document, tables }));

  // The server re-renders this provider after any action that changes the
  // document on disk (save, pull, preset apply, app switch). Adopting the new
  // document keeps the editor in step with the file without a full reload.
  const signature = document ? `${document.bundleId}:${document.updatedAt}` : "none";
  useEffect(() => {
    const { baseline, setDocument } = store.getState();
    const current = baseline ? `${baseline.bundleId}:${baseline.updatedAt}` : "none";
    if (current !== signature) setDocument(document);
    // `signature` stands in for the document: it changes exactly when a reload
    // should happen, and comparing it avoids reacting to identical re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, store]);

  return <StudioContext.Provider value={store}>{children}</StudioContext.Provider>;
}

export function useStudioStore(): StudioStore {
  const store = useContext(StudioContext);
  if (!store) throw new Error("useStudioStore must be used inside <StudioProvider>");
  return store;
}

export function useStudio<T>(selector: (state: StudioState) => T): T {
  return useStore(useStudioStore(), selector);
}

export function useChangeSummary() {
  const baseline = useStudio((state) => state.baseline);
  const draft = useStudio((state) => state.draft);
  return useMemo(() => summarizeChanges(baseline, draft), [baseline, draft]);
}

export function useStudioActions() {
  const store = useStudioStore();
  return useMemo(() => {
    const {
      setDocument,
      proposeDraft,
      commit,
      discard,
      setSaving,
      setCoefficient,
      setCoefficients,
      setPriceOverride,
      upsertProduct,
      removeProduct,
      setProductBasePrice,
      upsertGroup,
      removeGroup,
      assignProductToGroup,
      setIntroOverride,
      upsertPromotion,
      removePromotion,
      setAppSettings,
    } = store.getState();
    return {
      setDocument,
      proposeDraft,
      commit,
      discard,
      setSaving,
      setCoefficient,
      setCoefficients,
      setPriceOverride,
      upsertProduct,
      removeProduct,
      setProductBasePrice,
      upsertGroup,
      removeGroup,
      assignProductToGroup,
      setIntroOverride,
      upsertPromotion,
      removePromotion,
      setAppSettings,
    };
  }, [store]);
}
