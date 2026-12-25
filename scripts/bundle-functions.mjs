// Однофайловые сборки бота для редактора Supabase: supabase/functions/_bundles/*.ts
// Запуск после правок tg-bot, tg-cron или _shared: node scripts/bundle-functions.mjs
import { readFileSync, writeFileSync } from 'node:fs'

const dir = new URL('../supabase/functions/', import.meta.url)
const read = f => readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')
const shared = read('_shared/telegram.ts').replace(/^export /gm, '').trim()

for (const name of ['tg-bot', 'tg-cron']) {
  const index = read(`${name}/index.ts`).replace(/^import \{[^}]*\} from '\.\.\/_shared\/telegram\.ts'\n/m, '').trim()
  writeFileSync(new URL(`_bundles/${name}.ts`, dir),
    `// ${name} — однофайловая сборка для редактора Supabase\n` +
    `// Исходники: supabase/functions/${name}/index.ts + _shared/telegram.ts\n\n` +
    `${shared}\n\n// ${'═'.repeat(60)}\n\n${index}\n`)
}
