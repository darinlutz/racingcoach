import type { Language } from './i18n/languages';
import type { TargetLapWeather } from './targetLapWeather';
import { carPathForName } from './carModels/carPathByName.ts';
import { findSimulator } from './simulators.ts';

const targetWords = {
  en: ['Your target lap is from a different simulator.', 'Your target lap is from', 'at', 'in the', 'Your target lap was in the'],
  pt: ['Sua volta alvo é de outro simulador.', 'Sua volta alvo é de', 'em', 'com o', 'Sua volta alvo foi feita com o'],
  es: ['Tu vuelta objetivo es de otro simulador.', 'Tu vuelta objetivo es de', 'en', 'con el', 'Tu vuelta objetivo fue con el'],
  de: ['Deine Zielrunde stammt aus einem anderen Simulator.', 'Deine Zielrunde stammt aus', 'auf der Strecke', 'im', 'Deine Zielrunde war im'],
  fr: ['Ton tour cible vient d’un autre simulateur.', 'Ton tour cible vient de', 'sur le circuit de', 'avec la', 'Ton tour cible a été réalisé avec la'],
  it: ['Il tuo giro obiettivo proviene da un altro simulatore.', 'Il tuo giro obiettivo proviene da', 'sul circuito di', 'con la', 'Hai fatto il giro obiettivo con la'],
};

const carKey = (name: string) => name.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function targetBriefing(language: Language, metric: boolean, params: URLSearchParams, target: {
  simulator: string; car?: string; track?: string; sameTrack: boolean | null;
  weather: Pick<TargetLapWeather, 'airTempC' | 'humidityPct'> | null;
}) {
  const [differentSim, from, at, inCar, carOnly] = targetWords[language];
  const currentSim = findSimulator(params.get('sim') ?? '');
  const sim = currentSim && currentSim.id !== target.simulator ? findSimulator(target.simulator)?.displayName : undefined;
  const currentCar = params.get('car')?.trim();
  const targetPath = carPathForName(target.car);
  const currentPath = params.get('carPath')?.toLowerCase() || carPathForName(currentCar);
  const car = target.car && currentCar && currentCar !== 'Unknown Car' && target.car !== 'Unknown Car' &&
    carKey(target.car) !== carKey(currentCar) && !(targetPath && targetPath === currentPath) ? target.car : undefined;
  const track = target.sameTrack === false ? target.track : undefined;
  const lines: string[] = [];
  if (sim && !car && !track) lines.push(differentSim);
  else if (sim || track) {
    const place = sim && track ? `${sim} ${at} ${track}` : sim || track;
    lines.push(`${from} ${place}${car ? ` ${inCar} ${car}` : ''}.`);
  } else if (car) lines.push(`${carOnly} ${car}.`);
  // Weather is comparable only on the same layout, as in the original pit briefing.
  if (target.weather && target.sameTrack) lines.push(...weatherBriefing(language, metric, target.weather, params));
  return lines;
}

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
