/* eslint-disable @typescript-eslint/no-require-imports -- runner CommonJS independente do Next */
// Banco (supabase-js), web-push e server-only substituidos; nenhuma chamada real ao Supabase ou a Evolution.
const { createJiti } = require("jiti");
const path = require("node:path");
const run = createJiti(__filename, {
  alias: {
    "server-only": path.resolve(__dirname, "../node_modules/server-only/empty.js"),
    "@supabase/supabase-js": path.resolve(__dirname, "fake-supabase.cjs"),
    "next/server": path.resolve(__dirname, "fake-next-server.cjs"),
    "@/": path.resolve(__dirname, "../src") + "/",
  },
});
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://ficticio.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_ficticia";
run.import(path.resolve(__dirname, "check-evolution-webhook.ts")).catch((error) => { console.error(error); process.exitCode = 1; });
