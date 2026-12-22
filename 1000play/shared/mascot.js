// Талисман: 30 уровней, рост не линейный. Общий для сервера и браузера.
// Очки талисмана: партия +10, победа +10, закрытый раунд +2 (в среднем ≈ 23 за партию).
// Шаг до следующего уровня растёт в 1,2 раза: уровень 2 — за 1 партию, 10 — ≈ 18 партий, 20 — ≈ 135, 30 — ≈ 850.
// (×1,4 сделало бы 30-й уровень недостижимым: ≈ 1,3 млн очков.)

export const MAX_LEVEL = 30;
export const STEP0 = 20, RATIO = 1.2;
/** Очки, нужные для уровня L (1 — с нуля). */
export const pointsFor = L => (L <= 1 ? 0 : Math.round(STEP0 * (RATIO ** (L - 1) - 1) / (RATIO - 1) / 5) * 5);
export const mascotPoints = (s = {}) => (Number(s.games) || 0) * 10 + (Number(s.wins) || 0) * 10 + (Number(s.round_wins) || 0) * 2;

export function mascotLevel(points) {
  let level = 1;
  while (level < MAX_LEVEL && points >= pointsFor(level + 1)) level++;
  return { level, points, cur: pointsFor(level), next: level < MAX_LEVEL ? pointsFor(level + 1) : null };
}

/** Внешность меняется каждые 3 уровня: 10 ступеней. Файл картинки — «зверь-ступень». */
export const STAGES = [
  { id: 'baby', name: 'Малыш' }, { id: 'kid', name: 'Карапуз' }, { id: 'school', name: 'Школьник' },
  { id: 'teen', name: 'Подросток' }, { id: 'student', name: 'Студент' }, { id: 'adult', name: 'Взрослый' },
  { id: 'master', name: 'Мастер' }, { id: 'magister', name: 'Магистр' }, { id: 'king', name: 'Король' }, { id: 'legend', name: 'Легенда' },
];
/** Своё название у каждого из 30 уровней (картинки — docs/mascot-levels-brief.md). */
export const LEVEL_NAMES = [
  'Малыш', 'Шалунишка', 'Карточный кроха', 'Карапуз', 'Строитель кубиков', 'Знаменосец',
  'Первоклашка', 'Отличник', 'Грамотей', 'Подросток', 'Меломан', 'Фокусник',
  'Студент', 'Книжник', 'Выпускник', 'Взрослый', 'Пунктуальный', 'Франт',
  'Мастер', 'Знаток', 'Банкир', 'Магистр', 'Звездочёт', 'Чародей',
  'Король', 'Владыка', 'Государь', 'Легенда', 'Сияющий', 'Легенда Тысячи',
];
export const levelName = level => LEVEL_NAMES[Math.max(1, Math.min(LEVEL_NAMES.length, level)) - 1];
export const stageOf = level => STAGES[Math.min(STAGES.length - 1, Math.floor((level - 1) / 3))];

/** Оправа меняется каждые 5 уровней, внутри — от 1 до 5 звёзд. */
export const TIERS = [
  { id: 'plain', name: 'Без оправы' }, { id: 'bronze', name: 'Бронза' }, { id: 'silver', name: 'Серебро' },
  { id: 'gold', name: 'Золото' }, { id: 'emerald', name: 'Изумруд' }, { id: 'ruby', name: 'Рубин' }, { id: 'diamond', name: 'Бриллиант' },
];
export const tierOf = level => (level >= MAX_LEVEL ? TIERS[6] : TIERS[Math.min(5, Math.floor((level - 1) / 5))]); // 30-й — бриллиант
export const starsOf = level => (level >= MAX_LEVEL ? 5 : ((level - 1) % 5) + 1);

/** Картинка ступени: если нужная ещё не нарисована — ближайшая нарисованная ступень ниже (или аватарка зверя). */
export function artFor(animal, level, available) {
  // Своя картинка на каждый уровень: <зверь>-01 … <зверь>-30; пока не нарисована — картинка ступени.
  const own = `${animal}-${String(level).padStart(2, '0')}`;
  if (available.has(own)) return `/mascots/${own}.webp`;
  const idx = STAGES.indexOf(stageOf(level));
  for (let i = idx; i >= 0; i--) if (available.has(`${animal}-${STAGES[i].id}`)) return `/mascots/${animal}-${STAGES[i].id}.webp`;
  for (let i = idx + 1; i < STAGES.length; i++) if (available.has(`${animal}-${STAGES[i].id}`)) return `/mascots/${animal}-${STAGES[i].id}.webp`;
  return `/avatars/${animal}.webp`;
}
