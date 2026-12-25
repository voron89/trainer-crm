// Однофайловые сборки бота для редактора Supabase: supabase/functions/_bundles/*.ts
// Запуск после правок tg-bot, tg-cron или _shared: node scripts/bundle-functions.mjs
import { readFileSync, writeFileSync } from 'node:fs'

const dir = new URL('../supabase/functions/', import.meta.url)
const read = f => readFileSync(new URL(f, dir), 'utf8').replace(/\r\n/g, '\n')
const FILES = {
  'tg-bot': ['_shared/telegram.ts', '_shared/schedule-text.ts', 'tg-bot/series.ts', 'tg-bot/index.ts'],
  'tg-cron': ['_shared/telegram.ts', 'tg-cron/index.ts'],
}
// Свои модули идут в одном файле подряд: импорты между ними и слово export не нужны
const inline = f => read(f)
  .replace(/^import \{[^}]*\} from '\.\.?\/[^']*'\n/gm, '')
  .replace(/^export /gm, '').trim()

for (const [name, files] of Object.entries(FILES)) {
  writeFileSync(new URL(`_bundles/${name}.ts`, dir),
    `// ${name} — однофайловая сборка для редактора Supabase\n` +
    `// Исходники: supabase/functions/${[...files].reverse().join(' + ').replace(/^\S+\/index.ts/, `${name}/index.ts`)}\n\n` +
    `${files.map(inline).join(`\n\n// ${'═'.repeat(60)}\n\n`)}\n`)
}
