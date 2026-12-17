// src/coaching/HealthPage.js — подключение «Здоровья» iPhone.
//
// Сайт читать «Здоровье» не может, поэтому данные присылает команда из приложения
// «Команды» (public/LAB-Health.shortcut, собирается scripts/health-shortcut.py).
import { useEffect, useState } from 'react'
import { Check, Copy, Download, HeartPulse, Play, RefreshCw, ShieldCheck, Unplug } from 'lucide-react'
import { Card } from './Shell'
import { useCoaching } from './store'
import { fmtDay, today } from './model'

export const SHORTCUT_FILE = '/LAB-Health.shortcut'
export const RUN_URL = 'shortcuts://run-shortcut?name=' + 'LAB-Health'

export function fmtSync(ts) {
  const d = new Date(ts)
  const day = d.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' })
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' })
  return `${day === today() ? 'сегодня' : fmtDay(day)} в ${time}`
}

export default function HealthPage() {
  const c = useCoaching()
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sure, setSure] = useState(false)
  const android = /android/i.test(navigator.userAgent)
  const link = c.health
  const works = Boolean(link?.last_sync_at)

  // Клиент вернулся из «Команд» — сразу показываем, дошли ли данные
  const { refreshHealth } = c
  useEffect(() => {
    const on = () => document.visibilityState === 'visible' && refreshHealth().catch(() => {})
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [refreshHealth])

  async function run(fn) {
    setBusy(true); setError('')
    try { await fn() } catch (e) { setError('Не получилось: ' + (e.message || e)) }
    setBusy(false)
  }
  const copy = async text => {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch (_) { setCopied(false) }
  }
  const getCode = () => run(async () => { setCopied(false); setCode(await c.connectHealth()) })
  const refresh = () => run(async () => { const l = await c.refreshHealth(); if (!l?.last_sync_at) c.notify('Пока ничего не пришло') })
  const off = () => run(async () => { await c.disconnectHealth(); setCode(''); setSure(false); c.notify('Здоровье отключено') })

  const steps = <ol className="vl-steps">
    <li><b>Включите передачу в FatSecret</b>
      <p>В настройках FatSecret найдите «Здоровье» (Apple Health) и разрешите передавать питание и вес. Не пользуетесь FatSecret — пропустите.</p></li>
    <li><b>Получите личный код</b>
      <p>По нему кабинет понимает, что данные ваши. Никому его не отправляйте.</p>
      {code ? <div className="vl-code"><code>{code}</code><button className="vl-btn ghost" onClick={() => copy(code)}>{copied ? <Check size={16} /> : <Copy size={16} />}{copied ? 'Скопирован' : 'Скопировать'}</button></div>
        : <button className="vl-btn" onClick={getCode} disabled={busy}>{link ? 'Получить новый код' : 'Получить код'}</button>}
      {!code && link && <p>Новый код заменит прежний. Сначала удалите старую команду LAB-Health в приложении «Команды», потом установите заново: две одинаковые не запускаются.</p>}</li>
    <li><b>Установите команду</b>
      <p>Скачивайте в Safari. Откройте файл LAB-Health из загрузок: стрелка в строке Safari или «Файлы» → «Загрузки». Нажмите синюю кнопку настройки, вставьте код и добавьте команду.</p>
      {c.demo ? <button className="vl-btn ghost" onClick={() => c.notify('В демо команда не скачивается')}><Download size={16} /> Скачать команду</button>
        : <a className="vl-btn ghost" href={SHORTCUT_FILE} download><Download size={16} /> Скачать команду</a>}</li>
    <li><b>Запустите один раз</b>
      <p>iPhone спросит доступ к каждому показателю: включайте и разрешайте. Про отправку данных он спросит дважды, оба раза выберите «Разрешать всегда», иначе автоматическая отправка остановится на вопросе. В конце придёт уведомление «Готово, данные в кабинете».</p>
      <p>Если запуск завис, откройте команду (три точки) и нажмите «Разрешить доступ» в каждом блоке «Здоровья», затем ▶ внизу.</p>
      {!works && (c.demo ? <button className="vl-btn ghost" onClick={() => c.notify('В демо команда не запускается')}><Play size={16} /> Запустить</button>
        : <a className="vl-btn ghost" href={RUN_URL}><Play size={16} /> Запустить</a>)}</li>
    <li><b>Носите часы или браслет? Выберите источник шагов</b>
      <p>Иначе шаги часов и телефона сложатся, и получится вдвое больше. Откройте команду (три точки). В первом блоке «Здоровья», где тип Steps, нажмите «Добавить фильтр», вместо «Значение» выберите «Источник», а справа — свои часы. Без часов этот шаг не нужен.</p></li>
    <li><b>Сделайте отправку автоматической</b>
      <p>«Команды» → «Автоматизация» → «Новая автоматизация» → «Приложение» → FatSecret. Отметьте «Закрыто», снимите «Открыто», выберите «Запускать немедленно», нажмите «Далее» и укажите LAB-Health. Внесли еду, закрыли FatSecret — данные ушли тренеру.</p>
      <p>Без FatSecret выберите «Время суток» и час, когда телефон обычно у вас в руках: с заблокированного iPhone «Здоровье» данные не отдаёт.</p></li>
  </ol>

  return <div className="vl-page">
    <h1>Здоровье</h1>
    {!c.healthReady ? <Card><p className="vl-empty">Подключение ещё включается на сервере. Пока вносите день вручную.</p></Card> : <div className="vl-grid">
      <Card className="vl-c5 vl-health" title={works ? 'Подключено' : link ? 'Ждём первую отправку' : 'Не подключено'} icon={HeartPulse}>
        {works ? <p>Последние данные пришли <b>{fmtSync(link.last_sync_at)}</b>.</p>
          : <p className="vl-mute">{link ? 'Код создан. Установите команду и запустите её один раз.' : android ? 'Автоматическая отправка пока есть только для iPhone.' : 'Калории, белки, жиры, углеводы, вес, шаги и сон будут попадать в кабинет сами, без ручного ввода.'}</p>}
        {works && (c.demo ? <button className="vl-btn" onClick={() => c.notify('В демо команда не запускается')}><Play size={16} /> Отправить сейчас</button>
          : <a className="vl-btn" href={RUN_URL}><Play size={16} /> Отправить сейчас</a>)}
        {link && <button className="vl-link" onClick={refresh} disabled={busy}><RefreshCw size={15} /> Проверить, пришли ли данные</button>}
        {error && <p className="vl-err" role="alert">{error}</p>}
        <p className="vl-health-note"><ShieldCheck size={17} /><span>Отправляются только эти семь показателей за последние дни, сон — за последнюю ночь. Их видите вы, ваш тренер и владелец сети. То, что вы внесли или исправили вручную, не перезаписывается.</span></p>
        {link && (sure ? <div className="vl-row-btns"><button className="vl-btn ghost" onClick={off} disabled={busy}>Да, отключить</button><button className="vl-link mute" onClick={() => setSure(false)}>Отмена</button></div>
          : <button className="vl-link mute" onClick={() => setSure(true)}><Unplug size={15} /> Отключить</button>)}
      </Card>
      <Card className="vl-c7" title={works ? 'Как это настроено' : 'Как подключить'}>
        {android ? <p className="vl-empty">Подключение работает на iPhone. На Android вносите день кнопкой «+»: это занимает меньше минуты.</p>
          : works && !code ? <details className="vl-details"><summary>Показать шаги: новый телефон или что-то сломалось</summary>{steps}</details> : steps}
      </Card>
    </div>}
  </div>
}
