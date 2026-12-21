// Одиночная игра против ботов: кампания «Путь к Тысяче» (10 этапов с персонажами) и лестница ботов (уровни 1→5 подряд).
import { db, unlocks } from './db.js';
import { ACHIEVEMENTS } from './achievements.js';

db.exec(`
CREATE TABLE IF NOT EXISTS solo (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stage    INTEGER NOT NULL DEFAULT 1,   -- следующий этап кампании (11 — пройдена)
  ladder   INTEGER NOT NULL DEFAULT 1,   -- текущая ступень лестницы (1–5)
  ladder_best INTEGER NOT NULL DEFAULT 0, -- лучшая пройденная ступень
  ladder_wins INTEGER NOT NULL DEFAULT 0  -- сколько раз лестница пройдена целиком
);
`);

/** Этапы кампании: кто сидит за столом, до скольких очков, хаос. Персонажи — server/bot/personas.js. */
export const CAMPAIGN = [
  { title: 'Дача у бабушки', story: 'Летний вечер, веранда, пироги. Бабушка Зина учит играть.', bots: ['zina'], target: 500 },
  { title: 'Дед Семёныч', story: 'Дед помнит, как играли на спички. Не поддавайтесь его байкам.', bots: ['semenych'], target: 500 },
  { title: 'Купе поезда', story: 'Москва — Самара. Попутчик Витя и тётя Валя достают колоду.', bots: ['vitya', 'valya'], target: 500 },
  { title: 'Студенческая общага', story: 'Костя посчитал вероятности. Посмотрим, помогут ли они ему.', bots: ['kostya'], target: 1000 },
  { title: 'Вечер хаоса', story: 'Клоун Жужа приносит особые правила на каждый раунд.', bots: ['zhuzha', 'kostya'], target: 500, chaos: true },
  { title: 'Клуб на Арбате', story: 'Жора играет чисто. Говорят.', bots: ['zhora'], target: 1000 },
  { title: 'Профессорский стол', story: 'Профессор разбирает каждую партию. Дайте ему что разбирать.', bots: ['professor', 'valya', 'zhora'], target: 1000 },
  { title: 'Большая игра', story: 'За стол садится Маэстро. Каждый ход — как нота.', bots: ['maestro', 'professor'], target: 1000 },
  { title: 'Турнир мастеров', story: 'Мастера и хаос в одной партии.', bots: ['zhora', 'professor', 'maestro'], target: 1000, chaos: true },
  { title: 'Гроссмейстер Фёдор', story: 'Финал. Он видит почти всё. Почти.', bots: ['fedor'], target: 1000 },
];
export const LADDER_TOP = 5;

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const q = {
  get: db.prepare('SELECT * FROM solo WHERE user_id = ?'),
  ensure: db.prepare('INSERT OR IGNORE INTO solo (user_id) VALUES (?)'),
  stage: db.prepare('UPDATE solo SET stage = ? WHERE user_id = ?'),
  ladder: db.prepare('UPDATE solo SET ladder = ?, ladder_best = MAX(ladder_best, ?), ladder_wins = ladder_wins + ? WHERE user_id = ?'),
};

export function soloOf(userId) {
  q.ensure.run(userId);
  const r = q.get.get(userId);
  return {
    stage: r.stage, ladder: r.ladder, ladderBest: r.ladder_best, ladderWins: r.ladder_wins,
    campaign: CAMPAIGN.map((s, i) => ({ n: i + 1, title: s.title, story: s.story, bots: s.bots, target: s.target, chaos: !!s.chaos, done: i + 1 < r.stage, open: i + 1 <= r.stage })),
  };
}

/**
 * Итог одиночной партии. mode: { kind: 'campaign', stage } | { kind: 'ladder', level }.
 * Возвращает { text, unlocked: [достижения] } для уведомления.
 */
export function soloResult(userId, mode, won) {
  const s = soloOf(userId);
  const unlocked = [];
  const give = id => { if (unlocks.add(userId, 'ach:' + id)) unlocked.push(BY_ID.get(id)); };
  let text;
  if (mode.kind === 'campaign') {
    const st = CAMPAIGN[mode.stage - 1];
    if (won && mode.stage === s.stage) {
      q.stage.run(s.stage + 1, userId);
      text = mode.stage === CAMPAIGN.length ? 'Путь к Тысяче пройден! Вы победили Гроссмейстера Фёдора.' : `Этап «${st.title}» пройден! Открыт следующий: «${CAMPAIGN[mode.stage].title}».`;
      if (mode.stage >= 5) give('campaign_half');
      if (mode.stage === CAMPAIGN.length) give('campaign_done');
    } else text = won ? `Этап «${st.title}» сыгран ещё раз — победа!` : `Этап «${st.title}» не пройден. Попробуйте ещё раз!`;
  } else {
    if (mode.level !== s.ladder) return { text: null, unlocked };
    if (won) {
      const top = mode.level === LADDER_TOP;
      q.ladder.run(top ? 1 : mode.level + 1, mode.level, top ? 1 : 0, userId);
      text = top ? 'Лестница пройдена: все пять уровней подряд!' : `Ступень ${mode.level} взята. Дальше — уровень ${mode.level + 1}.`;
      if (top) give('ladder_top');
    } else {
      q.ladder.run(1, 0, 0, userId);
      text = `Лестница: поражение на ступени ${mode.level}. Начинаем снова с первой.`;
    }
  }
  return { text, unlocked };
}
