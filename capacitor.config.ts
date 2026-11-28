import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.voronovskiylab.trainercrm',
  appName: 'Trainer CRM',
  // CRA собирает в build/ — сюда Capacitor и смотрит
  webDir: 'build',

  // Раздел server намеренно пуст.
  // Прописать сюда server.url со ссылкой на Vercel — прямой путь
  // к реджекту по Guideline 4.2: ревьюер увидит браузер с одной вкладкой.
  // Фронт должен лежать внутри бандла, Supabase остаётся внешним API.

  ios: {
    contentInset: 'always',
    backgroundColor: '#0D0D0D',
  },
  android: {
    backgroundColor: '#0D0D0D',
  },
  plugins: {
    SplashScreen: {
      backgroundColor: '#0D0D0D',
      showSpinner: false,
      launchAutoHide: true,
    },
  },
}

export default config
