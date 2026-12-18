import type { Language } from './i18n/languages';
import type { TargetLapWeather } from './targetLapWeather';

const words = {
  en: ['Compared with your target lap', 'Air temperature', 'degrees', 'warmer', 'cooler', 'Humidity', 'percentage points higher', 'percentage points lower', 'Your target lap was slower by', 'Keep repeating these faster runs'],
  pt: ['Em relação à volta alvo', 'Temperatura do ar', 'graus', 'mais quente', 'mais frio', 'Umidade', 'pontos percentuais a mais', 'pontos percentuais a menos', 'Sua volta alvo foi mais lenta por', 'Continue repetindo estas passagens mais rápidas'],
  es: ['Respecto a tu vuelta objetivo', 'Temperatura del aire', 'grados', 'más cálido', 'más frío', 'Humedad', 'puntos porcentuales más', 'puntos porcentuales menos', 'Tu vuelta objetivo fue más lenta por', 'Sigue repitiendo estos tramos más rápidos'],
  de: ['Im Vergleich zur Zielrunde', 'Lufttemperatur', 'Grad', 'wärmer', 'kälter', 'Luftfeuchtigkeit', 'Prozentpunkte höher', 'Prozentpunkte niedriger', 'Deine Zielrunde war langsamer um', 'Wiederhole diese schnelleren Abschnitte'],
  fr: ['Par rapport au tour cible', 'Température de l’air', 'degrés', 'de plus', 'de moins', 'Humidité', 'points de plus', 'points de moins', 'Ton tour cible était plus lent de', 'Continue à reproduire ces passages plus rapides'],
  it: ['Rispetto al giro obiettivo', 'Temperatura dell’aria', 'gradi', 'in più', 'in meno', 'Umidità', 'punti percentuali in più', 'punti percentuali in meno', 'Il tuo giro obiettivo era più lento di', 'Continua a ripetere questi passaggi più veloci'],
};

export function weatherBriefing(language: Language, metric: boolean, target: Pick<TargetLapWeather, 'airTempC' | 'humidityPct'>, params: URLSearchParams) {
  const [intro, air, degrees, warmer, cooler, humidity, higher, lower] = words[language];
  const current = (key: string) => Number(params.get(key)?.trim() || NaN);
  const temp = current('airC');
  const rh = current('humidityPct');
  const lines = [];
  if (target.airTempC != null && temp >= -80 && temp <= 65) {
    const diff = temp - target.airTempC;
    if (Math.abs(diff) * 1.8 > 3) {
      const now = Math.round(metric ? temp : temp * 1.8 + 32);
      lines.push(`${air} ${now} ${degrees}, ${Math.round(Math.abs(diff) * (metric ? 1 : 1.8))} ${degrees} ${diff > 0 ? warmer : cooler}.`);
    }
  }
  if (target.humidityPct != null && rh >= 0 && rh <= 100) {
    const diff = rh - target.humidityPct;
    if (Math.abs(diff) >= 10) lines.push(`${humidity} ${Math.round(Math.abs(diff))} ${diff > 0 ? higher : lower}.`);
  }
  return lines.length ? [`${intro}: ${lines.join(' ')}`] : [];
}

export function targetGains(language: Language, target: number | undefined, laps: { id: string; lapTime: number }[],
  areas: { name: string; targetSeconds?: number; runs: { lap: string; seconds: number }[] }[]) {
  const seconds = (n: number) => n.toLocaleString(language, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' s';
  const fastest = laps.length ? laps.reduce((a, b) => a.lapTime <= b.lapTime ? a : b) : undefined;
  const headline = fastest && target && target > fastest.lapTime
    ? `${words[language][8]} ${seconds(target - fastest.lapTime)} (${fastest.id}). ` : '';
  const wins = areas.flatMap(({ name, targetSeconds, runs }) => {
    if (!targetSeconds || !runs.length) return [];
    const best = runs.reduce((a, b) => a.seconds <= b.seconds ? a : b);
    const gain = targetSeconds - best.seconds;
    return gain >= 0.0005 ? [`${name} (${best.lap}, −${seconds(gain)})`] : [];
  });
  return { headline, keep: wins.length ? [`${words[language][9]}: ${wins.join(', ')}.`] : [] };
}
