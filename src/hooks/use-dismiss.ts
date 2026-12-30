"use client";

import { useEffect, useRef } from "react";

/**
 * Fecha o painel aberto com Esc ou ao tocar fora dele.
 * Uma camada `fixed inset-0` não serve na barra do topo: o desfoque dela limita a camada à altura da própria barra.
 */
export function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  const latest = useRef(close);
  useEffect(() => { latest.current = close; }, [close]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && latest.current();
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && latest.current();
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside); };
  }, [open]);
  return ref;
}
