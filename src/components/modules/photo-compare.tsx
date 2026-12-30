"use client";

import { ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { cn } from "@/lib/utils";

export interface Mark { id: string; path: string; x: number; y: number; r: number; label: string }

/** Link temporário (10 min). A foto não fica em cache público nem no aparelho. */
export function useSigned(path?: string | null) {
  const [state, setState] = useState<{ path?: string | null; url: string | null }>({ url: null });
  useEffect(() => {
    if (!path || !isSupabaseEnabled) return;
    let alive = true;
    getSupabase().storage.from("vistorias").createSignedUrl(path, 600).then(({ data }) => alive && setState({ path, url: data?.signedUrl ?? null }));
    return () => { alive = false; };
  }, [path]);
  return state.path === path ? state.url : null;
}

function Photo({ title, path, marks, zoom, origin, onMove, onMark, demo }: { title: string; path?: string | null; marks: Mark[]; zoom: number; origin: [number, number]; onMove: (x: number, y: number) => void; onMark?: (path: string, x: number, y: number) => void; demo?: string }) {
  const url = useSigned(path), src = url ?? demo ?? null, box = useRef<HTMLDivElement>(null);
  const at = (e: React.PointerEvent | React.MouseEvent): [number, number] => { const r = box.current!.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100]; };
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 text-sm font-semibold">{title}</figcaption>
      <div ref={box} onPointerMove={(e) => zoom > 1 && onMove(...at(e))} onClick={(e) => { if (onMark && path && zoom === 1) onMark(path, ...at(e)); }} className={cn("relative aspect-[4/3] overflow-hidden rounded-xl border border-line bg-zinc-900", onMark && path && zoom === 1 && "cursor-crosshair")}>
        {src ? (
          <div className="absolute inset-0" style={{ transform: `scale(${zoom})`, transformOrigin: `${origin[0]}% ${origin[1]}%` }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- link temporário e privado: não passa pelo otimizador nem pelo cache */}
            <img src={src} alt={title} className="size-full object-contain" />
            {marks.filter((m) => m.path === path).map((m, i) => <span key={m.id} title={m.label} className="absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-red-400 text-xs font-bold text-white [text-shadow:0_1px_2px_black]" style={{ left: `${m.x}%`, top: `${m.y}%`, width: `${m.r * 2}%`, aspectRatio: 1 }}>{i + 1}</span>)}
          </div>
        ) : <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm text-[#fff]">{path ? (isSupabaseEnabled ? "Carregando foto…" : "Foto de exemplo") : "Foto não enviada para este ângulo"}</p>}
      </div>
    </figure>
  );
}

/** Mesmo ângulo, antes e depois, com o zoom andando junto nas duas fotos. No celular, uma abaixo da outra. */
export function PhotoCompare({ before, after, marks, onMark, demo }: { before?: string | null; after?: string | null; marks: Mark[]; onMark?: (path: string, x: number, y: number) => void; demo?: [string, string] }) {
  const [zoom, setZoom] = useState(1), [origin, setOrigin] = useState<[number, number]>([50, 50]);
  const move = (x: number, y: number) => setOrigin([x, y]), shown = marks.filter((m) => m.path === before || m.path === after);
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Photo title="Entrega" path={before} marks={marks} zoom={zoom} origin={origin} onMove={move} onMark={onMark} demo={demo?.[0]} />
        <Photo title="Devolução" path={after} marks={marks} zoom={zoom} origin={origin} onMove={move} onMark={onMark} demo={demo?.[1]} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <Button size="sm" variant="outline" aria-label="Diminuir zoom" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z - 1))}><ZoomOut /></Button><span className="tabular-nums" aria-live="polite">{zoom}×</span><Button size="sm" variant="outline" aria-label="Aumentar zoom" disabled={zoom >= 4} onClick={() => setZoom((z) => Math.min(4, z + 1))}><ZoomIn /></Button>
        <span className="text-muted">{zoom > 1 ? "Mova o dedo ou o mouse sobre a foto." : onMark ? "Toque na foto para marcar um ponto. A original não é alterada." : ""}</span>
      </div>
      {shown.length > 0 && <ol className="mt-2 list-decimal pl-5 text-sm text-muted">{[...shown.filter((m) => m.path === before), ...shown.filter((m) => m.path === after)].map((m) => <li key={m.id}>{m.label} ({m.path === before ? "entrega" : "devolução"})</li>)}</ol>}
    </div>
  );
}
