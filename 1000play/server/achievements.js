// Достижения: каждое открывает свою тематическую рубашку (ключ совпадает с BACKS[].achievement).
import { stats as statsDb, unlocks } from './db.js';

export const ACHIEVEMENTS = [
  { id: 'first_game', name: 'Новичок', desc: 'Сыграть первую партию' },
  { id: 'first_win', name: 'Первая победа', desc: 'Выиграть партию' },
  { id: 'wins_10', name: 'Ветеран', desc: 'Выиграть 10 партий' },
  { id: 'wins_50', name: 'Мастер', desc: 'Выиграть 50 партий' },
  { id: 'games_100', name: 'Сотня', desc: 'Сыграть 100 партий' },
  { id: 'rounds_100', name: 'Раундов 100', desc: 'Закрыть 100 раундов' },
  { id: 'kantrame', name: 'Кантраме', desc: 'Выложить всё за один ход и закрыть раунд' },
  { id: 'kantrame_5', name: 'Пятикратное кантраме', desc: 'Сделать кантраме 5 раз' },
  { id: 'ace_set', name: 'Четыре туза', desc: 'Собрать на столе сет из четырёх тузов' },
  { id: 'long_seq', name: 'Длинная цепь', desc: 'Последовательность из 10 и более карт' },
  { id: 'full_circle', name: 'Полный круг', desc: 'Последовательность из 13 и более карт' },
  { id: 'joker_swap', name: 'Ловкость рук', desc: 'Забрать джокера со стола' },
  { id: 'bridge_big', name: 'Мостостроитель', desc: 'Забрать из моста 8 и более карт' },
  { id: 'open_100', name: 'Мощный старт', desc: 'Открыться на 100+ очков одним ходом' },
  { id: 'round_150', name: 'Звёздный раунд', desc: 'Набрать 150+ очков за раунд' },
  { id: 'comeback', name: 'Феникс', desc: 'Победить, побывав в минусе на 100 и больше' },
  { id: 'eight_players', name: 'Большой стол', desc: 'Сыграть партию на 8 игроков' },
  { id: 'four_jokers', name: 'Цирк', desc: 'Держать на руках четыре джокера' },
  { id: 'night_owl', name: 'Сова', desc: 'Закончить партию между полуночью и 5 утра (МСК)' },
  { id: 'fast_win', name: 'Блиц', desc: 'Выиграть партию за 5 раундов или быстрее' },
];

const moscowHour = () => Number(new Intl.DateTimeFormat('ru-RU', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Moscow' }).format(new Date()));

/**
 * Обработка событий движка. userIdOf(seat) → id аккаунта или null (бот).
 * Возвращает [{ userId, achievement }] — впервые открытые достижения.
 */
export function processEvents(game, events, userIdOf) {
  const opened = [];
  const unlock = (seat, id) => {
    const userId = userIdOf(seat);
    if (userId && unlocks.add(userId, 'ach:' + id)) opened.push({ userId, achievement: ACHIEVEMENTS.find(a => a.id === id) });
  };
  const checkStats = seat => {
    const userId = userIdOf(seat);
    if (!userId) return;
    const s = statsDb.get(userId);
    if (s.games >= 1) unlock(seat, 'first_game');
    if (s.wins >= 1) unlock(seat, 'first_win');
    if (s.wins >= 10) unlock(seat, 'wins_10');
    if (s.wins >= 50) unlock(seat, 'wins_50');
    if (s.games >= 100) unlock(seat, 'games_100');
    if (s.round_wins >= 100) unlock(seat, 'rounds_100');
    if (s.kantrame >= 1) unlock(seat, 'kantrame');
    if (s.kantrame >= 5) unlock(seat, 'kantrame_5');
  };

  for (const ev of events) {
    switch (ev.type) {
      case 'meld': {
        const m = ev.meld;
        if (m.type === 'set' && m.slots[0].as === 1 && m.slots.length === 4) unlock(ev.seat, 'ace_set');
        if (m.type === 'seq' && m.slots.length >= 10) unlock(ev.seat, 'long_seq');
        if (m.type === 'seq' && m.slots.length >= 13) unlock(ev.seat, 'full_circle');
        break;
      }
      case 'open': if (ev.value >= 100) unlock(ev.seat, 'open_100'); break;
      case 'swap': unlock(ev.seat, 'joker_swap'); break;
      case 'bridge': if (ev.count >= 8) unlock(ev.seat, 'bridge_big'); break;
      case 'fourJokers': unlock(ev.seat, 'four_jokers'); break;
      case 'roundEnd':
        for (const s of ev.scores) {
          const userId = userIdOf(s.seat);
          if (!userId || s.out) continue;
          statsDb.add(userId, { rounds: 1, round_wins: s.seat === ev.winner ? 1 : 0, kantrame: s.seat === ev.winner && ev.kantrame ? 1 : 0 });
          if (s.score >= 150) unlock(s.seat, 'round_150');
          checkStats(s.seat);
        }
        break;
      case 'gameEnd': {
        const night = moscowHour() < 5;
        game.players.forEach((p, seat) => {
          const userId = userIdOf(seat);
          if (!userId) return;
          const won = ev.winners.includes(seat);
          statsDb.add(userId, { games: 1, wins: won ? 1 : 0, points: p.total, best_game: p.total });
          if (game.players.length === 8) unlock(seat, 'eight_players');
          if (night) unlock(seat, 'night_owl');
          if (won && p.minTotal <= -100) unlock(seat, 'comeback');
          if (won && game.round <= 5) unlock(seat, 'fast_win');
          checkStats(seat);
        });
        break;
      }
    }
  }
  return opened;
}
