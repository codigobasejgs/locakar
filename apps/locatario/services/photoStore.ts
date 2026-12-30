import { Directory, File, Paths } from "expo-file-system";

/**
 * Fotos ainda não enviadas, no celular: pasta privada do app, separada por conta. A pasta temporária da câmera pode ser
 * limpa pelo sistema. O rascunho guarda só a referência: no iOS o caminho da pasta muda a cada atualização do app.
 */
export const LOCAL = "foto:";
const folder = (owner: string) => new Directory(Paths.document, "vistorias", owner);
const file = (ref: string) => { const [owner, id] = ref.slice(LOCAL.length).split("/"); return new File(folder(owner), `${id}.jpg`); };

/** Guarda a foto já comprimida e devolve a referência usada no rascunho. */
export async function keepPhoto(owner: string, id: string, uri: string) {
  const ref = `${LOCAL}${owner}/${id}`;
  try {
    folder(owner).create({ intermediates: true, idempotent: true });
    await new File(uri).copy(file(ref));
  } catch { throw new Error("Não foi possível guardar a foto neste aparelho. Libere espaço e tente de novo."); }
  return ref;
}
export async function photoUri(ref: string): Promise<string | null> {
  if (!ref.startsWith(LOCAL)) return ref;
  const f = file(ref);
  return f.exists ? f.uri : null;
}
export async function dropPhotos(refs: string[]) {
  for (const ref of refs.filter((r) => r.startsWith(LOCAL))) try { const f = file(ref); if (f.exists) f.delete(); } catch { /* já não existe */ }
}
/** Todas as fotos de uma conta (sair da conta). */
export async function dropOwner(owner: string) {
  try { const d = folder(owner); if (d.exists) d.delete(); } catch { /* já não existe */ }
}
