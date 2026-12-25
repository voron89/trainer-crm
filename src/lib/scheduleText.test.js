// Разбор команды «поставить тренировки» для бота
import { parseSeries, mergeSeries, missingFields, planSeries, searchClients, slotLabel, describeDays } from '../../supabase/functions/_shared/schedule-text.ts'

const NOW = new Date('2026-12-25T10:00:00Z') // пятница, 12:00 по Киеву
const parse = (t, expect) => parseSeries(t, NOW, expect)
const plan = t => {
  const p = parse(t)
  expect([t, p.problem, p.unknown, missingFields(p.req)]).toEqual([t, '', '', []])
  return planSeries(p.req, NOW)
}
const dates = t => plan(t).slots.map(slotLabel)

test('контрольный пример: 8 тренировок с 4 января', () => {
  const p = parse('Иванов 8 тренировок пн чт 19:00 с 4 января')
  expect(p.isCommand).toBe(true)
  expect(p.req).toEqual({ name: 'иванов', days: [{ day: 1, time: '19:00' }, { day: 4, time: '19:00' }], count: 8, weeks: null, start: '2027-01-04', duration: null })
  const s = plan('Иванов 8 тренировок пн чт 19:00 с 4 января').slots
  expect(s.map(slotLabel)).toEqual(['пн 04.01 19:00', 'чт 07.01 19:00', 'пн 11.01 19:00', 'чт 14.01 19:00', 'пн 18.01 19:00', 'чт 21.01 19:00', 'пн 25.01 19:00', 'чт 28.01 19:00'])
  expect(s[0]).toBe('2027-01-04T17:00:00.000Z')
})

test('контрольный пример: 2 недели, разное время, сегодняшнее уже прошло', () => {
  expect(dates('Петрова 2 недели вт 18:00 пт 10:30')).toEqual(['вт 29.12 18:00', 'пт 01.01 10:30', 'вт 05.01 18:00', 'пт 08.01 10:30'])
})

test('контрольный пример: нет количества — спрашиваем', () => {
  const p = parse('Иванов пн чт 19:00')
  expect(p.isCommand).toBe(true)
  expect(missingFields(p.req)).toEqual(['count'])
})

test('контрольный пример: перевод часов не сдвигает 19:00', () => {
  const { slots } = plan('Иванов 4 тренировки вс 19:00 с 14 марта')
  expect(slots.map(slotLabel)).toEqual(['вс 14.03 19:00', 'вс 21.03 19:00', 'вс 28.03 19:00', 'вс 04.04 19:00'])
  expect(slots.map(s => s.slice(11, 16))).toEqual(['17:00', '17:00', '16:00', '16:00'])
})

test('украинский текст', () => {
  expect(dates("Іванов вісім тренувань понеділок четвер о 19:00 з 4 січня")).toHaveLength(8)
  expect(dates('Петренко 2 тижні вівторок 18:00 п’ятниця 10:30')).toEqual(['вт 29.12 18:00', 'пт 01.01 10:30', 'вт 05.01 18:00', 'пт 08.01 10:30'])
  expect(dates('Анна 2 тренування неділя 9:00')).toEqual(['вс 27.12 09:00', 'вс 03.01 09:00'])
})

test('сегодняшняя тренировка, если время ещё не прошло', () => {
  expect(dates('Анна 2 тренировки пт 12:30')).toEqual(['пт 25.12 12:30', 'пт 01.01 12:30'])
  expect(dates('Анна 2 тренировки пт 12:00')).toEqual(['пт 01.01 12:00', 'пт 08.01 12:00'])
})

test('варианты записи времени, срока и длительности', () => {
  const r = t => parse(t).req
  expect(r('Анна 4 тренировки ср в 9').days).toEqual([{ day: 3, time: '09:00' }])
  expect(r('Анна 4 тренировки ср в 7 вечера').days[0].time).toBe('19:00')
  expect(r('Анна 4 тренировки ср 19.30').days[0].time).toBe('19:30')
  expect(r('Анна 4 тренировки ср 19 часов').days[0].time).toBe('19:00')
  expect(r('Анна 4 тренировки 19:00 ср пт').days.map(d => d.time)).toEqual(['19:00', '19:00'])
  expect(r('Анна 4 тренировки 19:00 ср 18:00 пт').days).toEqual([{ day: 3, time: '19:00' }, { day: 5, time: '18:00' }])
  expect(r('Анна пн ср 19:00 пт 18:00 на месяц')).toMatchObject({ weeks: 4, days: [{ day: 1, time: '19:00' }, { day: 3, time: '19:00' }, { day: 5, time: '18:00' }] })
  expect(r('Анна 4 тренировки по 90 мин ср 19:00').duration).toBe(90)
  expect(r('Анна 4 тренировки по 1,5 часа ср 19:00').duration).toBe(90)
  expect(r('Анна 4 тренировки ср 19:00-20:30')).toMatchObject({ duration: 90, days: [{ day: 3, time: '19:00' }] })
  expect(r('Анна 2 раза в неделю пн чт 19:00 8 тренировок')).toMatchObject({ count: 8, weeks: null, name: 'анна' })
  expect(r('Запиши Анну Петрову на 8 тренировок по пн и чт в 19:00, начиная с 04.01.2027')).toMatchObject({ name: 'анну петрову', count: 8, start: '2027-01-04' })
  expect(r('Анна 4 тренировки ср 19:00 с понедельника')).toMatchObject({ start: '2026-12-28', days: [{ day: 3, time: '19:00' }] })
  expect(r('Анна 4 тренировки ср 19:00 со следующей недели').start).toBe('2026-12-28')
})

test('дата без года в прошлом — следующий год, с годом — отказ', () => {
  expect(parse('Анна 4 тренировки ср 9:00 с 1 декабря').req.start).toBe('2027-12-01')
  expect(parse('Анна 4 тренировки ср 9:00 с 25 декабря').req.start).toBe('2026-12-25')
  expect(parse('Анна 4 тренировки ср 9:00 с 01.12.2026').problem).toMatch(/уже прошла/)
  expect(parse('Анна 4 тренировки ср 9:00 с 31 февраля').problem).toMatch(/Нет такой даты/)
})

test('непонятное не додумываем', () => {
  expect(parse('Анна 4 тренировки пн-чт 9:00').problem).toMatch(/два дня или все подряд/)
  expect(parse('Анна ср 9:00 по 28 января').problem).toMatch(/окончания/)
  expect(parse('Анна 4 тренировки пн 9:00 10:00').problem).not.toBe('')
  expect(parse('Анна 4 тренировки пн 25:00').problem).toMatch(/время/)
  expect(parse('Анна 4 тренировки пн 9:00 15').unknown).toBe('15')
  expect(missingFields(parse('Анна 8 пн чт 19:00').req)).toEqual(['count'])
  expect(missingFields(parse('Анна 4 тренировки пн 9:00 чт').req)).toEqual([]) // одно время на все дни
  expect(missingFields(parse('8 тренировок пн 9:00 чт 10:00 пт').req)).toEqual(['name', 'time'])
})

test('обычные сообщения командой не считаются', () => {
  for (const t of ['спасибо', 'Привет, как дела?', 'в пн не могу', 'увидимся в 19:00', '/today', 'отмена', '']) expect([t, parse(t).isCommand]).toEqual([t, false])
})

test('пределы: 60 тренировок и 12 месяцев', () => {
  const run = t => planSeries(parse(t).req, NOW)
  expect(run('Анна 60 тренировок пн ср пт 9:00').slots).toHaveLength(60)
  expect(run('Анна 61 тренировка пн ср пт 9:00').problem).toMatch(/60/)
  expect(run('Анна 30 недель пн ср пт 9:00').problem).toMatch(/90 тренировок/)
  expect(run('Анна 55 тренировок пн 9:00').problem).toMatch(/12 месяцев/)
  expect(run('Анна 0 тренировок пн 9:00').problem).toMatch(/хотя бы одна/)
  expect(run('Анна 8 тренировок 3 недели пн чт 9:00').problem).toMatch(/это 6 тр/)
  expect(run('Анна 6 тренировок 3 недели пн чт 9:00').slots).toHaveLength(6)
})

test('ответ на вопрос дополняет запрос', () => {
  const ask = (first, answer) => {
    const base = parse(first).req
    return mergeSeries(base, parse(answer, missingFields(base)))
  }
  expect(ask('Иванов пн чт 19:00', '8')).toMatchObject({ name: 'иванов', count: 8 })
  expect(ask('Иванов пн чт 19:00', '3 недели')).toMatchObject({ count: null, weeks: 3 })
  expect(ask('Иванов 8 тренировок пн чт', '19:00').days.map(d => d.time)).toEqual(['19:00', '19:00'])
  expect(ask('Иванов 8 тренировок пн чт', 'в 19').days.map(d => d.time)).toEqual(['19:00', '19:00'])
  expect(ask('Иванов 8 тренировок пн чт', '19').days.map(d => d.time)).toEqual(['19:00', '19:00'])
  expect(ask('Иванов 8 тренировок', 'пн 19:00 чт 18:00').days).toEqual([{ day: 1, time: '19:00' }, { day: 4, time: '18:00' }])
  expect(ask('8 тренировок пн чт 19:00', 'Иванов')).toMatchObject({ name: 'иванов', count: 8 })
  expect(missingFields(ask('Иванов пн чт 19:00', 'спасибо'))).toEqual(['count'])
})

test('поиск клиента', () => {
  const list = ['Иванов Пётр', 'Иванова Анна', 'Анна Коваль', 'Дима малый', 'Середа Олег'].map(full_name => ({ full_name }))
  const f = q => searchClients(list, q).found.map(c => c.full_name)
  expect(f('иванов')).toEqual(['Иванов Пётр'])
  expect(f('ПЕТР иванов')).toEqual(['Иванов Пётр'])
  expect(f('анна')).toEqual(['Иванова Анна', 'Анна Коваль'])
  expect(f('иванову анну')).toEqual(['Иванова Анна'])
  expect(f('дима')).toEqual(['Дима малый'])
  expect(f('иванов сергей')).toEqual([])
  expect(searchClients(list, 'ивонов').similar.map(c => c.full_name)[0]).toBe('Иванов Пётр')
  expect(searchClients(list, 'ивонов').similar.length).toBeLessThanOrEqual(3)
  expect(searchClients(list, 'xyz')).toEqual({ found: [], similar: [] })
  expect(parse('Середа 8 тренировок пн чт 19:00').req).toMatchObject({ name: 'середа', days: [{ day: 1 }, { day: 4 }] })
})

test('описание дней', () => {
  expect(describeDays(parse('пн чт 19:00').req)).toBe('пн чт 19:00')
  expect(describeDays(parse('вт 18:00 пт 10:30').req)).toBe('вт 18:00, пт 10:30')
})
