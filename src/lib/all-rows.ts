type Page = { data: unknown; error: { code?: string; message: string } | null };

/**
 * Consulta inteira, de 1.000 em 1.000: a API corta em 1.000 linhas sem avisar.
 * Ordene por uma coluna única no fim (ex.: `.order("id")`) para nenhuma linha repetir ou sumir entre as páginas.
 */
export async function allRows<T>(query: { range(from: number, to: number): PromiseLike<Page> }): Promise<{ data: T[] | null; error: Page["error"] }> {
  const out: T[] = [];
  for (let at = 0; ; at += 1000) {
    const { data, error } = await query.range(at, at + 999);
    if (error) return { data: null, error };
    const page = (data as T[] | null) ?? [];
    out.push(...page);
    if (page.length < 1000) return { data: out, error: null };
  }
}
