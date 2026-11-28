// supabase/functions/delete-account/index.ts
//
// Удаление собственного аккаунта. Требование App Store 5.1.1(v) и Google Play:
// если в приложении есть регистрация, удалить аккаунт должно быть можно из
// самого приложения, а не письмом в поддержку.
//
// Деплой:
//   supabase functions deploy delete-account
//
// SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY Supabase подставляет сам,
// вручную ничего задавать не нужно. service_role живёт только здесь,
// в браузер он не попадает.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    // 1. Кто просит — берём строго из JWT, не из тела запроса
    const authHeader = req.headers.get('Authorization') ?? ''
    const token = authHeader.replace('Bearer ', '').trim()
    if (!token) return json({ error: 'Не передан токен авторизации' }, 401)

    const anon = createClient(SUPABASE_URL, ANON_KEY)
    const { data: { user }, error: authError } = await anon.auth.getUser(token)
    if (authError || !user) return json({ error: 'Недействительная сессия' }, 401)

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    // 2. Роль читаем из базы, а не из метаданных пользователя:
    //    raw_user_meta_data заполняет сам клиент при регистрации
    const { data: profile } = await admin
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()

    const role = profile?.role ?? 'client'

    if (role === 'client') {
      // Клиент уходит — тренер сохраняет обезличенную карточку для отчётности.
      // Без этого clients.profile_id просто обнулился бы (ON DELETE SET NULL),
      // а имя, телефон и email клиента остались бы лежать в базе.
      await admin
        .from('clients')
        .update({
          full_name: 'Удалённый пользователь',
          phone: null,
          email: null,
          avatar_url: null,
          birth_date: null,
          notes: null,
          status: 'finished',
          profile_id: null,
        })
        .eq('profile_id', user.id)
    }

    // 3. Таблицы вне supabase_schema.sql — чистим отдельно и мягко:
    //    их может не быть в конкретном окружении
    for (const table of ['client_requests', 'gym_rent']) {
      for (const column of ['profile_id', 'trainer_id', 'user_id']) {
        try {
          await admin.from(table).delete().eq(column, user.id)
        } catch (_) {
          // нет такой таблицы или колонки — идём дальше
        }
      }
    }
    try {
      if (user.email) {
        await admin.from('client_requests').delete().eq('email', user.email)
      }
    } catch (_) { /* таблицы может не быть */ }

    // 4. Удаляем пользователя. Дальше отрабатывает каскад из схемы:
    //    auth.users -> profiles -> clients -> training_programs -> workouts
    //    -> exercises -> exercise_sets, а также schedule, workout_logs, payments
    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id)
    if (deleteError) {
      console.error('deleteUser failed:', deleteError)
      return json({ error: 'Не удалось удалить аккаунт. Попробуйте позже.' }, 500)
    }

    return json({ success: true, role })
  } catch (e) {
    console.error('delete-account error:', e)
    return json({ error: 'Внутренняя ошибка сервера' }, 500)
  }
})
