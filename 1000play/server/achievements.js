// Достижения — реестр из docs/achievements.md и их проверка по событиям движка.
import { stats as statsDb, unlocks, users as usersDb } from './db.js';
import { slotsValue } from '../shared/rules.js';

const A = (id, name, desc, rarity, group, extra = {}) => ({ id, name, desc, rarity, group, ...extra });

export const ACHIEVEMENTS = [
  // --- Из прошлых записей (редкость назначена, на согласовании) ---
  A('bridge_master', 'Мастер моста', 'Взять карты из моста 10 раз', 'common', 'Мост'),
  A('generous', 'Щедрый игрок', 'Дополнить выкладки 20 раз', 'common', 'Выкладки'),
  A('first_close', 'Первое закрытие', 'Впервые закрыть раунд', 'common', 'Раунды'),
  A('perfect_turn', 'Идеальный ход', 'За один ход взять карту, выложить комбинацию, подложить и сбросить', 'rare', 'Выкладки'),
  A('games_1000', 'Тысяча тысяч', 'Сыграть 1000 партий', 'legendary', 'Разное'),
  A('bridge_engineer', 'Мостовой инженер', 'Забрать из моста сразу все карты', 'rare', 'Мост'),
  A('absolute_champion', 'Абсолютный чемпион', 'Выиграть все раунды партии', 'legendary', 'Победы'),
  A('unlucky_hero', 'Невезучий герой', 'Проиграть все раунды партии', 'rare', 'Победы'),
  A('silent_thousand', 'Тысяча без закрытий', 'Впервые дойти до 1000+ очков, не закрыв в партии ни одного раунда', 'epic', 'Очки'),
  A('so_close', 'Победа близка', 'Проиграть партию, имея 975+ очков', 'rare', 'Победы'),
  A('round_100', 'Сотня', 'Набрать 100+ очков за раунд', 'common', 'Очки'),
  A('round_200', 'Двести', 'Набрать 200+ очков за раунд', 'rare', 'Очки'),
  A('round_300', 'Триста', 'Набрать 300+ очков за раунд', 'epic', 'Очки'),
  A('round_400', 'Четыреста', 'Набрать 400+ очков за раунд', 'epic', 'Очки'),
  A('round_500', 'Пятьсот', 'Набрать 500+ очков за раунд', 'legendary', 'Очки'),
  A('contra', 'Контры', 'Закрыть раунд своим первым ходом в раунде (с добором и финальным сбросом)', 'legendary', 'Раунды'),

  // --- Победы ---
  A('first_win', 'Первая победа', 'Выиграть партию', 'common', 'Победы'),
  A('wins_5', 'Пятёрка', 'Выиграть 5 партий', 'common', 'Победы'),
  A('wins_10', 'Десятка', 'Выиграть 10 партий', 'rare', 'Победы'),
  A('wins_50', 'Полсотни', 'Выиграть 50 партий', 'epic', 'Победы', { back: true }),
  A('wins_100', 'Сотня побед', 'Выиграть 100 партий', 'legendary', 'Победы', { back: true }),
  A('streak_3', 'Серия', 'Выиграть 3 партии подряд', 'rare', 'Победы'),
  A('streak_5', 'Непобедимый', 'Выиграть 5 партий подряд', 'epic', 'Победы', { back: true }),
  A('blitz', 'Блиц', 'Выиграть партию за 6 раундов или быстрее', 'epic', 'Победы', { back: true }),
  A('big_table', 'Большой стол', 'Выиграть партию, в которой 6 и больше игроков', 'rare', 'Победы'),
  A('duelist', 'Дуэлянт', 'Выиграть 10 партий один на один', 'rare', 'Победы'),
  A('bot_tamer', 'Укротитель ботов', 'Выиграть партию против трёх и больше ботов', 'common', 'Победы'),
  A('photo_finish', 'Фотофиниш', 'Выиграть партию с отрывом не больше 25 очков', 'rare', 'Победы'),
  A('rout', 'Разгром', 'Выиграть, когда у всех соперников меньше 500 очков', 'epic', 'Победы', { back: true }),
  // --- Раунды ---
  A('closes_10', 'Закрывающий', 'Закрыть 10 раундов', 'common', 'Раунды'),
  A('closes_100', 'Сотня закрытий', 'Закрыть 100 раундов', 'rare', 'Раунды'),
  A('closes_500', 'Пятьсот закрытий', 'Закрыть 500 раундов', 'epic', 'Раунды', { back: true }),
  A('hat_trick', 'Хет-трик', 'Закрыть 3 раунда подряд в одной партии', 'rare', 'Раунды'),
  A('kantrame', 'Кантраме', 'Выложить все карты за один ход и закрыть раунд', 'rare', 'Раунды'),
  A('kantrame_10', 'Мастер кантраме', 'Сделать кантраме 10 раз', 'epic', 'Раунды', { back: true }),
  A('double_kantrame', 'Двойное кантраме', 'Два кантраме в одной партии', 'legendary', 'Раунды', { back: true }),
  A('last_cards', 'На последней карте', 'Закрыть раунд, когда в колоде 3 карты или меньше', 'rare', 'Раунды'),
  A('quick_exit', 'Быстрый выход', 'Закрыть раунд не позже своего третьего хода', 'epic', 'Раунды', { back: true }),
  // --- Очки ---
  A('points_1000', 'Первая тысяча', 'Набрать 1 000 очков суммарно за все партии', 'common', 'Очки'),
  A('points_10000', 'Десять тысяч', 'Набрать 10 000 очков суммарно', 'rare', 'Очки'),
  A('points_100000', 'Сто тысяч', 'Набрать 100 000 очков суммарно', 'legendary', 'Очки', { back: true }),
  A('no_minus', 'Без минусов', 'Партия без единого отрицательного раунда', 'epic', 'Очки', { back: true }),
  A('phoenix', 'Феникс', 'Выиграть, побывав на −100 или ниже', 'epic', 'Очки', { back: true }),
  A('comeback', 'Камбэк', 'Выиграть, отставав от лидера на 300+ очков', 'legendary', 'Очки', { back: true }),
  A('exact_1000', 'Точно в цель', 'Закончить партию ровно с 1000 очков', 'legendary', 'Очки', { back: true }),
  A('overshoot', 'Перелёт', 'Закончить партию с 1300+ очков', 'epic', 'Очки', { back: true }),
  A('minus_100', 'Минус сотня', 'Получить −100 или меньше за раунд', 'common', 'Очки'),
  // --- Выкладки ---
  A('first_open', 'Открытие', 'Впервые открыться', 'common', 'Выкладки'),
  A('open_30', 'Ровно тридцать', 'Открыться ровно на 30 очков', 'common', 'Выкладки'),
  A('open_100', 'Мощный старт', 'Открыться на 100+ очков одним ходом', 'rare', 'Выкладки'),
  A('triple_open', 'Тройной удар', 'Открыться сразу тремя и больше комбинациями', 'rare', 'Выкладки'),
  A('four_aces', 'Четыре туза', 'Выложить сет из четырёх тузов', 'epic', 'Выкладки', { back: true }),
  A('full_set', 'Полный сет', 'Выложить сет всех четырёх мастей без джокеров', 'common', 'Выкладки'),
  A('long_chain', 'Длинная цепь', 'Последовательность из 8+ карт', 'rare', 'Выкладки'),
  A('full_circle', 'Полный круг', 'Последовательность из 13+ карт', 'epic', 'Выкладки', { back: true }),
  A('through_ace', 'Через туза', 'Последовательность с переходом K–A–2', 'common', 'Выкладки'),
  A('royal_suit', 'Королевская масть', 'Последовательность 10–J–Q–K–A', 'rare', 'Выкладки'),
  A('builder', 'Строитель', '5 своих комбинаций на столе в одном раунде', 'rare', 'Выкладки'),
  A('feeder', 'Подкидыш', 'Дополнить чужие выкладки 5 раз за раунд', 'rare', 'Выкладки'),
  // --- Джокеры ---
  A('first_joker', 'Первый джокер', 'Выложить джокера на стол', 'common', 'Джокеры'),
  A('double_joker', 'Двойной джокер', 'Выложить комбинацию с двумя джокерами', 'common', 'Джокеры'),
  A('sleight', 'Ловкость рук', 'Забрать джокера со стола, заменив его картой', 'common', 'Джокеры'),
  A('pickpocket', 'Карманник', 'Забрать 3 джокера со стола за раунд', 'epic', 'Джокеры', { back: true }),
  A('circus', 'Цирк', 'Держать на руках все 4 джокера', 'legendary', 'Джокеры', { back: true }),
  A('fake_ace', 'Туз-самозванец', 'Выложить джокера в сет тузов', 'rare', 'Джокеры'),
  A('joker_pocket', 'Джокер в кармане', 'Закончить раунд с джокером на руках', 'common', 'Джокеры'),
  A('jester', 'Шутник', 'Закрыть раунд, выложив за раунд 2+ джокеров', 'common', 'Джокеры'),
  // --- Мост ---
  A('first_bridge', 'Первый мост', 'Впервые взять карты из моста', 'common', 'Мост'),
  A('big_catch', 'Большой улов', 'Взять из моста 6+ карт за раз', 'rare', 'Мост'),
  A('bridge_builder', 'Мостостроитель', 'Взять из моста 10+ карт за раз', 'epic', 'Мост', { back: true }),
  A('bridge_close', 'Мост в дело', 'Взять из моста и закрыть раунд в тот же ход', 'epic', 'Мост', { back: true }),
  // --- Разное ---
  A('regular', 'Завсегдатай', 'Сыграть 100 партий', 'rare', 'Разное'),
  A('marathon', 'Марафонец', 'Сыграть партию из 20+ раундов', 'rare', 'Разное'),
  A('full_table', 'Восьмёрка', 'Сыграть партию за полным столом из 8 игроков', 'rare', 'Разное'),
  // Очевидцы: за то, что вы были за столом, когда соперник сделал что-то великое.
  A('witness_kantrame', 'Свидетель кантраме', 'Увидеть, как соперник за вашим столом делает кантраме', 'rare', 'Разное'),
  A('witness_legend', 'Очевидец легенды', 'Быть за столом, когда соперник получает легендарное достижение', 'epic', 'Разное'),
  A('beat_creator', 'Победил Создателя', 'Выиграть испытание «Победи создателя» — дуэль до 1000 с ботом в стиле автора игры', 'legendary', 'Разное'),
  A('witness_double', 'Видел всё', 'Увидеть, как один соперник делает два кантраме за одну партию', 'legendary', 'Разное'),
  A('night_owl', 'Сова', 'Закончить партию между 00:00 и 05:00 по Москве', 'common', 'Разное'),
  A('week', 'Неделя за столом', 'Играть 7 дней подряд', 'rare', 'Разное'),

  // --- Редкие (третья волна): 995 и ещё 50 ---
  A('total_995', 'Без пяти тысяча', 'После раунда иметь ровно 995 очков', 'epic', 'Очки', { back: true }),
  A('lose_995', 'Пять очков до счастья', 'Проиграть партию, закончив её ровно с 995 очками', 'legendary', 'Очки', { back: true }),
  A('total_500', 'Экватор', 'После раунда иметь ровно 500 очков', 'rare', 'Очки'),
  A('win_1500', 'Полторы тысячи', 'Закончить партию с 1500+ очков', 'legendary', 'Очки', { back: true }),
  A('minus_200', 'Минус двести', 'Получить −200 или меньше за раунд', 'legendary', 'Очки'),
  A('negative_game', 'Глубокий минус', 'Закончить партию с отрицательным счётом', 'legendary', 'Очки'),
  A('steady_12', 'Стабильность', '12 раундов подряд в плюсе в одной партии', 'epic', 'Очки'),
  A('turnaround', 'Разворот', 'Выиграть партию, получив в первом раунде −100 или меньше', 'legendary', 'Очки', { back: true }),
  A('last_to_first', 'Из последних в первые', 'Выиграть партию, будучи последним после 5-го раунда', 'rare', 'Победы'),
  A('wire_to_wire', 'От звонка до звонка', 'Выиграть партию из 8+ раундов, единолично лидируя после каждого раунда', 'rare', 'Победы', { back: true }),
  A('win_by_500', 'Недосягаемый', 'Выиграть с отрывом 500+ очков от второго места', 'rare', 'Победы'),
  A('dark_horse', 'Тёмная лошадка', 'Выиграть, будучи последним перед финальным раундом (3+ игрока)', 'legendary', 'Победы', { back: true }),
  A('shared_win', 'Одна вершина на двоих', 'Разделить победу в партии', 'legendary', 'Победы', { back: true }),
  A('comeback_500', 'Чудо', 'Выиграть, отставав от лидера на 500+ очков', 'legendary', 'Победы', { back: true }),
  A('blitz_4', 'Молния', 'Выиграть партию за 4 раунда или быстрее', 'legendary', 'Победы', { back: true }),
  A('everyone_closed', 'Всем поровну', 'Партия на 4+ игроков, где каждый закрыл не меньше трёх раундов', 'epic', 'Разное'),
  A('ultramarathon', 'Ультрамарафон', 'Сыграть партию из 30+ раундов', 'legendary', 'Разное'),
  A('frozen_3', 'Заморозка', 'Три раунда подряд не открыться в одной партии', 'epic', 'Разное'),
  A('first_four', 'С порога', 'Закрыть первые четыре раунда партии', 'rare', 'Раунды'),
  A('kantrame_row', 'Кантраме дуплетом', 'Кантраме в двух раундах подряд', 'legendary', 'Раунды', { back: true }),
  A('kantrame_300', 'Кантраме на триста', 'Набрать кантраме 300+ очков за раунд', 'legendary', 'Раунды', { back: true }),
  A('kantrame_clean', 'Кантраме без шуток', 'Кантраме, не выложив за раунд ни одного джокера', 'epic', 'Раунды'),
  A('joker_discard', 'Джокер в мост', 'Закрыть раунд, сбросив последним джокера', 'epic', 'Раунды'),
  A('no_deck', 'Без колоды', 'Закрыть раунд, ни разу за раунд не взяв из колоды', 'epic', 'Раунды'),
  A('bridge_finish', 'Мостовой финиш', 'Взять из моста 5+ карт и закрыть раунд в тот же ход', 'epic', 'Мост'),
  A('second_wind', 'Второе дыхание', 'Закрыть раунд после того, как колода пересобиралась из моста', 'legendary', 'Раунды'),
  A('all_or_nothing', 'Всё или ничего', 'Закрыть раунд за ход, начатый с 13+ картами на руках (не первым ходом)', 'legendary', 'Раунды'),
  A('patience', 'Терпение', 'Закрыть раунд на 25-м своём ходу или позже', 'rare', 'Раунды'),
  A('dry_round', 'Всухую', 'Закрыть раунд за столом на 3+ игроков, когда ни один соперник не открылся', 'epic', 'Раунды'),
  A('all_jokers_out', 'Все шуты мои', 'Закрыть раунд, когда все 4 джокера лежат в твоих выкладках', 'epic', 'Джокеры', { back: true }),
  A('open_200', 'Громкое открытие', 'Открыться на 200+ очков', 'legendary', 'Выкладки', { back: true }),
  A('open_4', 'Четыре сразу', 'Открыться четырьмя и больше комбинациями', 'legendary', 'Выкладки'),
  A('ace_to_ace', 'От туза до туза', 'Последовательность, в которой два туза', 'legendary', 'Выкладки', { back: true }),
  A('seq_20', 'Змей Горыныч', 'Последовательность из 20+ карт', 'legendary', 'Выкладки', { back: true }),
  A('eight_aces', 'Восемь тузов', 'Выложить в одном раунде два сета тузов', 'epic', 'Выкладки', { back: true }),
  A('seq_100', 'Длинная сотня', 'Довести последовательность до 100+ очков', 'legendary', 'Выкладки'),
  A('architect', 'Архитектор', '11 своих комбинаций на столе в одном раунде', 'rare', 'Выкладки'),
  A('patron', 'Меценат', 'Дополнить чужие выкладки 10 раз за раунд', 'legendary', 'Выкладки'),
  A('finishing_touch', 'Последний штрих', 'Дважды за партию закрыть чужой сет тузов четвёртым тузом', 'rare', 'Выкладки'),
  A('set_collector', 'Коллекционер сетов', 'Закрыть 5 сетов за раунд', 'epic', 'Выкладки'),
  A('conveyor', 'Конвейер', 'Выложить 3 новых сета за один ход', 'rare', 'Выкладки'),
  A('chain_reaction', 'Цепная реакция', 'Выложить 3 новые последовательности за один ход', 'rare', 'Выкладки'),
  A('three_jokers_meld', 'Три шута в ряд', 'Комбинация с тремя и больше джокерами', 'epic', 'Джокеры'),
  A('joker_ball', 'Джокерный бал', 'Выложить 3 джокера за один ход', 'epic', 'Джокеры', { back: true }),
  A('three_jokers_hand', 'Тройка шутов', 'Держать на руках 3 джокера одновременно', 'rare', 'Джокеры'),
  A('double_swap', 'Двойная подмена', 'Забрать двух джокеров со стола за один ход', 'rare', 'Джокеры'),
  A('illusionist', 'Иллюзионист', 'Забрать джокера со стола 10 раз', 'rare', 'Джокеры'),
  A('whole_bridge', 'Весь мост', 'Взять из моста 15+ карт за раз', 'legendary', 'Мост', { back: true }),
  A('bridge_twice', 'Добор', 'Взять из моста дважды за один ход', 'rare', 'Мост'),
  A('bridge_magnate', 'Мостовой магнат', 'Взять из моста 20+ карт за один ход', 'legendary', 'Мост', { back: true }),
  A('insatiable', 'Ненасытный', 'Взять из моста 40+ карт за раунд', 'epic', 'Мост'),
  A('bridge_keeper', 'Смотритель моста', 'Взять из моста 100 раз', 'epic', 'Мост'),

  // --- Красивые числа (все очки кратны 5, поэтому только такие) ---
  A('total_555', 'Три пятёрки', 'После раунда иметь ровно 555 очков', 'epic', 'Числа', { back: true }),
  A('round_streak', 'Круглый счёт', 'Три раунда подряд заканчивать с круглым счётом: 100, 200 … (кратным сотне)', 'legendary', 'Числа'),
  A('total_365', 'Год за столом', 'После раунда иметь ровно 365 очков', 'rare', 'Числа'),
  A('win_1005', 'Впритык', 'Закончить партию ровно с 1005 очками', 'epic', 'Числа'),
  A('zero_round', 'Ноль в ноль', 'Раунд с выкладками, в котором штраф за руку съел все очки: ровно 0', 'rare', 'Числа'),
  A('mirror', 'Зеркало', 'После раунда сравняться по очкам с соперником, когда у обоих 500+', 'rare', 'Числа'),
  A('double_1000', 'Тысяча на двоих', 'Закончить партию ровно с 1000 очков вместе с соперником', 'legendary', 'Числа', { back: true }),

  // --- Режимы стола ---
  A('chaos_win', 'Хаос укрощён', 'Выиграть партию в режиме «Хаос»', 'rare', 'Победы'),
  A('fast_win', 'Короткая дистанция', 'Выиграть быструю партию до 500', 'common', 'Победы'),

  // --- Одиночная игра ---
  A('ladder_top', 'Покоритель лестницы', 'Обыграть ботов всех пяти уровней подряд', 'epic', 'Одиночная игра', { back: true }),
  A('campaign_half', 'Полпути', 'Пройти пять этапов «Пути к Тысяче»', 'rare', 'Одиночная игра'),
  A('campaign_done', 'Путь к Тысяче', 'Пройти всю кампанию и обыграть Гроссмейстера Фёдора', 'legendary', 'Одиночная игра', { back: true }),

  // --- Соревнования ---
  A('season_full', 'Сезон пройден', 'Набрать 100 очков сезона за месяц', 'rare', 'Соревнования'),
  A('season_champion', 'Чемпион сезона', 'Занять первое место в сезоне', 'legendary', 'Соревнования', { back: true }),
  A('cup_winner', 'Обладатель кубка', 'Выиграть кубок по сетке', 'epic', 'Соревнования', { back: true }),
  A('league_diamond', 'Алмазная лига', 'Подняться в алмазную лигу (Эло 1700+)', 'legendary', 'Соревнования'),

  // --- Коллекции, задачи, праздники ---
  A('album_suit', 'Золотая масть', 'Собрать в альбоме все 13 золотых карт одной масти', 'epic', 'Коллекции'),
  A('album_full', 'Полный альбом', 'Собрать все 54 золотые карты', 'legendary', 'Коллекции', { back: true }),
  A('travel_end', 'Кругосветка', 'Пройти весь маршрут путешествия', 'epic', 'Коллекции'),
  A('mascot_legend', 'Легенда-талисман', 'Вырастить талисман до 30-го уровня', 'legendary', 'Коллекции'),
  A('puzzle_10', 'Решатель задач', 'Решить 10 задач дня', 'rare', 'Коллекции'),
  A('puzzle_week', 'Неделя задач', 'Решать задачу дня 7 дней подряд без ошибок', 'epic', 'Коллекции'),
  A('event_newyear', 'Новогодняя партия', 'Сыграть в новогодние каникулы', 'rare', 'Праздники'),
  A('event_march8', 'Весенний букет', 'Сыграть 8 Марта', 'rare', 'Праздники'),
  A('event_bday', 'С днём рождения, Тысяча!', 'Сыграть в день рождения игры', 'rare', 'Праздники'),

  // --- Календарь и рекорды дня ---
  A('login_7', 'Неделя подряд', 'Забирать награду дня 7 дней подряд', 'rare', 'Календарь', { back: true }),
  A('login_30', 'Месяц за столом', 'Забирать награду дня 30 дней подряд', 'epic', 'Календарь', { back: true }),
  A('day_record', 'Рекорд дня', 'Установить рекорд дня: лучший раунд, кантраме или улов из моста', 'rare', 'Календарь'),

  // --- Пассивные: открывают столы ---
  A('t_newcomer', 'Новосёл', 'Сыграть 5 партий', 'common', 'Столы', { table: 'felt-blue' }),
  A('t_lodger', 'Постоялец', 'Заходить в игру в 3 разных дня', 'common', 'Столы', { table: 'felt-burgundy' }),
  A('t_carpenter', 'Столяр', 'Сыграть 25 партий', 'common', 'Столы', { table: 'oak' }),
  A('t_innkeeper', 'Трактирщик', 'Сыграть 100 раундов', 'rare', 'Столы', { table: 'tavern' }),
  A('t_tea', 'Чаепитие', '30 дней с регистрации и хотя бы 10 партий', 'rare', 'Столы', { table: 'grandma' }),
  A('t_dacha', 'Дачник', 'Сыграть 10 партий в выходные', 'rare', 'Столы', { table: 'veranda' }),
  A('t_cabinetmaker', 'Краснодеревщик', 'Провести за столом 10 часов', 'rare', 'Столы', { table: 'walnut' }),
  A('t_fellow', 'Попутчик', 'Сыграть с 20 разными живыми игроками', 'rare', 'Столы', { table: 'train' }),
  A('t_summer', 'Летний сезон', 'Сыграть партию с июня по август', 'common', 'Столы', { table: 'beach' }),
  A('t_newyear', 'С Новым годом', 'Сыграть партию с 25 декабря по 10 января', 'common', 'Столы', { table: 'newyear' }),
  A('t_gentleman', 'Джентльмен', 'Провести за столом 50 часов', 'epic', 'Столы', { table: 'leather' }),
  A('t_marble', 'Мраморный зал', 'Сыграть 500 раундов', 'epic', 'Столы', { table: 'marble' }),
  A('t_highroller', 'Хайроллер', 'Сыграть 300 партий', 'epic', 'Столы', { table: 'casino' }),
  A('t_veteran', 'Ветеран стола', 'Год с регистрации и 200 партий', 'legendary', 'Столы', { table: 'space' }),

  // --- Секретные (условия на согласовании) ---
  A('silent_watcher', 'Тихий наблюдатель', 'Выиграть партию, ни разу не взяв из моста', 'rare', 'Секретные', { secret: true }),
  A('chaos_tamer', 'Покоритель хаоса', 'Закрыть раунд, в котором колода дважды пересобиралась из моста', 'epic', 'Секретные', { secret: true, back: true }),
  A('bridge_madman', 'Мостовой безумец', 'Взять из моста 5 раз за раунд', 'epic', 'Секретные', { secret: true, back: true }),
  A('ace_up_sleeve', 'Туз в рукаве', 'Закрыть раунд, сбросив последним туза', 'common', 'Секретные', { secret: true }),
  A('unexpected_rescue', 'Неожиданное спасение', 'Выиграть, закрыв раунд, перед которым у соперника было 975+', 'legendary', 'Секретные', { secret: true, back: true }),
  A('blessed_move', 'Благой ход', 'Выложить комбинаций на 150+ очков за один ход', 'epic', 'Секретные', { secret: true, back: true }),
  A('bridge_dragon', 'Дракон моста', 'Забрать весь мост, когда в нём 12+ карт', 'epic', 'Секретные', { secret: true, back: true }),
  A('joker_keeper', 'Хранитель джокеров', 'Продержать джокера на руках 10 своих ходов и выложить его', 'rare', 'Секретные', { secret: true }),
  A('eternal_student', 'Вечный ученик', 'Проиграть 10 партий', 'rare', 'Секретные', { secret: true }),
  A('invisible_hand', 'Невидимая рука', 'Закрыть раунд самым первым ходом раунда (13 карт, без добора)', 'legendary', 'Секретные', { secret: true, back: true }),
];

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));

// Форматтер создаётся один раз: его создание дорогое, а moscow() зовётся на каждом ходу.
const MSK = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short',
});
export const moscow = (date = new Date()) => {
  const parts = Object.fromEntries(MSK.formatToParts(date).map(p => [p.type, p.value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour),
    month: Number(parts.month), date: Number(parts.day), weekend: parts.weekday === 'Sat' || parts.weekday === 'Sun',
  };
};

const DAY = 86400e3;

/** Пассивные достижения по накопленной статистике. user — строка users (нужна дата регистрации). */
export function checkPassive(user, extra = {}) {
  const s = statsDb.get(user.id);
  if (!s) return [];
  const age = Date.now() - user.created_at;
  const out = [];
  const give = (cond, id) => { if (cond && unlocks.add(user.id, 'ach:' + id)) out.push(BY_ID.get(id)); };
  give(s.games >= 5, 't_newcomer');
  give(extra.visits >= 3, 't_lodger');
  give(s.games >= 25, 't_carpenter');
  give(s.rounds >= 100, 't_innkeeper');
  give(age >= 30 * DAY && s.games >= 10, 't_tea');
  give(s.weekend_games >= 10, 't_dacha');
  give(s.play_seconds >= 10 * 3600, 't_cabinetmaker');
  give(extra.opponents >= 20, 't_fellow');
  give(s.play_seconds >= 50 * 3600, 't_gentleman');
  give(s.rounds >= 500, 't_marble');
  give(s.games >= 300, 't_highroller');
  give(age >= 365 * DAY && s.games >= 200, 't_veteran');
  return out;
}

/** Номиналы подряд в последовательности (по as). */
const asSeq = meld => meld.slots.map(s => s.as);
function containsRun(seq, run) {
  for (let i = 0; i + run.length <= seq.length; i++) if (run.every((r, k) => seq[i + k] === r)) return true;
  return false;
}

/**
 * Проверка событий движка. userIdOf(seat) → id аккаунта или null (бот / заменён ботом).
 * Возвращает [{ userId, achievement }] — впервые открытые.
 */
export function processEvents(game, events, userIdOf) {
  const opened = [];
  const give = (seat, id) => {
    const userId = userIdOf(seat);
    if (userId && unlocks.add(userId, 'ach:' + id)) opened.push({ userId, achievement: BY_ID.get(id) });
  };
  const when = (seat, cond, id) => { if (cond) give(seat, id); };
  const statOf = seat => { const u = userIdOf(seat); return u ? statsDb.get(u) : null; };
  const addStat = (seat, delta) => { const u = userIdOf(seat); if (u) statsDb.add(u, delta); };

  function cumulative(seat) {
    const s = statOf(seat);
    if (!s) return;
    when(seat, s.bridge_takes >= 1, 'first_bridge');
    when(seat, s.bridge_takes >= 10, 'bridge_master');
    when(seat, s.additions >= 20, 'generous');
    when(seat, s.round_wins >= 1, 'first_close');
    when(seat, s.round_wins >= 10, 'closes_10');
    when(seat, s.round_wins >= 100, 'closes_100');
    when(seat, s.round_wins >= 500, 'closes_500');
    when(seat, s.kantrame >= 1, 'kantrame');
    when(seat, s.kantrame >= 10, 'kantrame_10');
    when(seat, s.wins >= 1, 'first_win');
    when(seat, s.wins >= 5, 'wins_5');
    when(seat, s.wins >= 10, 'wins_10');
    when(seat, s.wins >= 50, 'wins_50');
    when(seat, s.wins >= 100, 'wins_100');
    when(seat, s.win_streak >= 3, 'streak_3');
    when(seat, s.win_streak >= 5, 'streak_5');
    when(seat, s.duel_wins >= 10, 'duelist');
    when(seat, s.games >= 100, 'regular');
    when(seat, s.games >= 1000, 'games_1000');
    when(seat, s.losses >= 10, 'eternal_student');
    when(seat, s.points >= 1000, 'points_1000');
    when(seat, s.points >= 10000, 'points_10000');
    when(seat, s.points >= 100000, 'points_100000');
    when(seat, s.swaps >= 10, 'illusionist');
    when(seat, s.bridge_takes >= 100, 'bridge_keeper');
  }

  for (const ev of events) {
    const s = ev.seat;
    switch (ev.type) {
      case 'open':
        give(s, 'first_open');
        when(s, ev.value === 30, 'open_30');
        when(s, ev.value >= 100, 'open_100');
        when(s, ev.groups >= 3, 'triple_open');
        when(s, ev.value >= 200, 'open_200');
        when(s, ev.groups >= 4, 'open_4');
        break;

      case 'meld': {
        const m = ev.meld;
        const mine = m.slots.filter(x => x.by === s);
        const jokersMine = mine.filter(x => x.card.joker).length;
        if (m.type === 'set') {
          when(s, m.slots[0].as === 1 && m.slots.length === 4, 'four_aces');
          when(s, m.slots.length === 4 && m.slots.every(x => !x.card.joker), 'full_set');
          when(s, m.slots[0].as === 1 && jokersMine > 0, 'fake_ace');
        } else {
          const seq = asSeq(m);
          when(s, seq.length >= 8, 'long_chain');
          when(s, seq.length >= 13, 'full_circle');
          when(s, containsRun(seq, [13, 1, 2]), 'through_ace');
          when(s, containsRun(seq, [10, 11, 12, 13, 1]), 'royal_suit');
          when(s, seq.filter(r => r === 1).length >= 2, 'ace_to_ace');
          when(s, seq.length >= 20, 'seq_20');
        }
        when(s, m.type === 'seq' && slotsValue(m.type, m.slots) >= 100, 'seq_100');
        when(s, jokersMine > 0 && m.slots.filter(x => x.card.joker).length >= 3, 'three_jokers_meld');
        when(s, ev.ownMelds >= 11, 'architect');
        if (ev.created && m.type === 'set' && m.slots[0].as === 1) {
          const aceSets = (game.state?.melds || []).filter(x => x.owner === s && x.type === 'set' && x.slots[0].as === 1).length;
          when(s, aceSets >= 2, 'eight_aces');
        }
        when(s, jokersMine > 0, 'first_joker');
        when(s, ev.created && m.slots.filter(x => x.card.joker).length >= 2, 'double_joker');
        when(s, ev.ownMelds >= 5, 'builder');
        if (!ev.created) {
          addStat(s, { additions: 1 });
          when(s, ev.addsOthers >= 5, 'feeder');
          when(s, ev.addsOthers >= 10, 'patron');
          cumulative(s);
        }
        break;
      }

      case 'swap':
        give(s, 'sleight');
        when(s, ev.roundSwaps >= 3, 'pickpocket');
        when(s, ev.turnSwaps >= 2, 'double_swap');
        addStat(s, { swaps: 1 });
        cumulative(s);
        break;

      case 'bridge':
        addStat(s, { bridge_takes: 1 });
        when(s, ev.count >= 6, 'big_catch');
        when(s, ev.count >= 10, 'bridge_builder');
        when(s, ev.all && ev.count >= 2, 'bridge_engineer');
        when(s, ev.all && ev.count >= 12, 'bridge_dragon');
        when(s, ev.roundTakes >= 5, 'bridge_madman');
        when(s, ev.count >= 15, 'whole_bridge');
        when(s, ev.turnTakes >= 2, 'bridge_twice');
        when(s, ev.turnCards >= 20, 'bridge_magnate');
        when(s, ev.roundCards >= 40, 'insatiable');
        cumulative(s);
        break;

      case 'fourJokers': give(s, 'circus'); break;
      case 'jokersInHand': give(s, 'three_jokers_hand'); break;
      case 'setClosed':
        when(s, ev.foreignAceSets >= 2, 'finishing_touch');
        when(s, ev.roundClosed >= 5, 'set_collector');
        break;
      case 'jokerKept': give(s, 'joker_keeper'); break;

      case 'turnEnd': {
        const t = ev.info;
        when(s, t.drew && t.newMelds > 0 && t.adds > 0, 'perfect_turn');
        when(s, t.meldValue >= 150, 'blessed_move');
        when(s, t.newSets >= 3, 'conveyor');
        when(s, t.newSeqs >= 3, 'chain_reaction');
        when(s, t.jokers >= 3, 'joker_ball');
        break;
      }

      case 'roundEnd': {
        const w = ev.winner;
        for (const sc of ev.scores) {
          if (sc.out || !userIdOf(sc.seat)) continue;
          const won = sc.seat === w;
          addStat(sc.seat, { rounds: 1, round_wins: won ? 1 : 0, kantrame: won && ev.kantrame ? 1 : 0, best_round: sc.score });
          for (const [lim, id] of [[100, 'round_100'], [200, 'round_200'], [300, 'round_300'], [400, 'round_400'], [500, 'round_500']]) when(sc.seat, sc.score >= lim, id);
          when(sc.seat, sc.score <= -100, 'minus_100');
          when(sc.seat, sc.score <= -200, 'minus_200');
          const gt = game.track[sc.seat];
          when(sc.seat, gt.hit995, 'total_995');
          when(sc.seat, gt.hit500, 'total_500');
          when(sc.seat, gt.maxPosStreak >= 12, 'steady_12');
          when(sc.seat, gt.maxNoOpen >= 3, 'frozen_3');
          const tot = game.players[sc.seat].total;
          when(sc.seat, tot === 555, 'total_555');
          when(sc.seat, gt.maxRoundStreak >= 3, 'round_streak');
          when(sc.seat, tot === 365, 'total_365');
          when(sc.seat, sc.table > 0 && sc.score === 0, 'zero_round');
          when(sc.seat, tot >= 500 && game.players.some((o, i) => i !== sc.seat && !o.out && o.total === tot), 'mirror');
          when(sc.seat, ev.jokersInHand[sc.seat], 'joker_pocket');
          cumulative(sc.seat);
        }
        if (w != null && ev.close) {
          const c = ev.close;
          const t = game.track[w];
          when(w, c.turnsBefore === 0 && c.drew, 'contra');
          when(w, c.turnsBefore === 0 && !c.drew, 'invisible_hand');
          when(w, c.turnsBefore <= 2, 'quick_exit');
          when(w, c.drew === 'bridge', 'bridge_close');
          when(w, c.deckLeft <= 3, 'last_cards');
          when(w, c.reshuffles >= 2, 'chaos_tamer');
          when(w, c.jokersMelded >= 2, 'jester');
          when(w, !c.lastCard.joker && c.lastCard.rank === 1, 'ace_up_sleeve');
          when(w, t.streak >= 3, 'hat_trick');
          when(w, t.kantrame >= 2, 'double_kantrame');
          when(w, t.kantrameRow, 'kantrame_row');
          when(w, ev.kantrame && ev.scores[w].score >= 300, 'kantrame_300');
          when(w, ev.kantrame && c.jokersMelded === 0, 'kantrame_clean');
          when(w, !!c.lastCard.joker, 'joker_discard');
          when(w, c.deckDraws === 0 && c.turnsBefore > 0, 'no_deck');
          when(w, c.drew === 'bridge' && c.bridgeCards >= 5, 'bridge_finish');
          when(w, c.reshuffles >= 1, 'second_wind');
          when(w, c.turnsBefore >= 1 && c.startHand >= 13, 'all_or_nothing');
          when(w, c.turnsBefore >= 24, 'patience');
          when(w, ev.scores.filter(x => !x.out).length >= 3 && ev.scores.every((x, i) => i === w || x.out || !ev.opened[i]), 'dry_round');
          when(w, c.ownJokers >= 4, 'all_jokers_out');
          when(w, game.round === 4 && t.roundWins === 4, 'first_four');
        }
        break;
      }

      case 'gameEnd': {
        // Достижения, завязанные на 1000 очков, считаются только в обычной партии (не в быстрой до 500).
        const full = (game.target || 1000) === 1000;
        const { day, hour } = moscow();
        const n = game.players.length;
        const totals = game.players.map(p => p.total);
        const sorted = [...totals].sort((a, b) => b - a);
        const lastRound = game.rounds[game.rounds.length - 1] || [];
        game.players.forEach((p, seat) => {
          if (!userIdOf(seat)) return;
          const t = game.track[seat];
          const won = ev.winners.includes(seat);
          const others = game.players.filter((_, i) => i !== seat);
          const now = moscow();
          addStat(seat, {
            games: 1, wins: won ? 1 : 0, losses: won ? 0 : 1, win_streak: won ? 1 : 0,
            duel_wins: won && n === 2 ? 1 : 0, points: p.total, best_game: p.total,
            play_seconds: Math.round((Date.now() - (game.startedAt || Date.now())) / 1000),
            weekend_games: now.weekend ? 1 : 0,
          });
          const u = userIdOf(seat);
          const humans = game.players.map((_, i) => userIdOf(i)).filter(Boolean);
          const opponents = statsDb.addOpponents(u, humans);
          when(seat, now.month >= 6 && now.month <= 8, 't_summer');
          when(seat, (now.month === 12 && now.date >= 25) || (now.month === 1 && now.date <= 10), 't_newyear');
          const userRow = usersDb.byId(u);
          if (userRow) for (const a of checkPassive(userRow, { opponents, visits: statsDb.markVisit(u, now.day) })) opened.push({ userId: u, achievement: a });
          when(seat, statsDb.markDay(u, day) >= 7, 'week');
          when(seat, n === 8, 'full_table');
          when(seat, hour < 5, 'night_owl');
          when(seat, game.round >= 20 && !p.out, 'marathon');
          when(seat, !p.out && !t.negRound, 'no_minus');
          when(seat, full && p.total === 1000, 'exact_1000');
          when(seat, full && p.total >= 1300, 'overshoot');
          when(seat, full && t.firstReach === 0, 'silent_thousand');
          when(seat, game.round >= 30 && !p.out, 'ultramarathon');
          if (won) {
            when(seat, game.chaos, 'chaos_win');
            when(seat, (game.target || 1000) === 500, 'fast_win');
          }
          when(seat, !p.out && p.total < 0, 'negative_game');
          when(seat, n >= 4 && game.track.every((x, i) => game.players[i].out || x.roundWins >= 3), 'everyone_closed');
          when(seat, full && p.total >= 1500, 'win_1500');
          when(seat, full && p.total === 1005, 'win_1005');
          when(seat, full && p.total === 1000 && game.players.some((o, i) => i !== seat && o.total === 1000), 'double_1000');
          if (won) {
            when(seat, full && game.round <= 6, 'blitz');
            when(seat, n >= 6, 'big_table');
            when(seat, others.filter(o => o.bot).length >= 3, 'bot_tamer');
            when(seat, sorted.length > 1 && p.total - sorted[1] <= 25, 'photo_finish');
            when(seat, full && others.every(o => o.total < 500), 'rout');
            when(seat, p.minTotal <= -100, 'phoenix');
            when(seat, t.maxBehind >= 300, 'comeback');
            when(seat, t.roundWins === game.round, 'absolute_champion');
            when(seat, t.bridgeTakes === 0, 'silent_watcher');
            const closedLast = game.state?.roundResult?.winner === seat;
            const threatened = game.players.some((o, i) => i !== seat && o.total - (lastRound[i] || 0) >= 975);
            when(seat, closedLast && threatened, 'unexpected_rescue');
            when(seat, t.firstRound != null && t.firstRound <= -100, 'turnaround');
            when(seat, t.lastAfter5 && game.round > 5, 'last_to_first');
            when(seat, t.ledAll && game.round >= 8, 'wire_to_wire');
            when(seat, sorted.length > 1 && p.total - sorted[1] >= 500, 'win_by_500');
            const prev = game.players.map((o, i) => o.total - (lastRound[i] || 0));
            when(seat, n >= 3 && game.round > 1 && game.players.every((o, i) => i === seat || o.out || prev[seat] < prev[i]), 'dark_horse');
            when(seat, ev.winners.length > 1, 'shared_win');
            when(seat, t.maxBehind >= 500, 'comeback_500');
            when(seat, full && game.round <= 4, 'blitz_4');
          } else {
            when(seat, !p.out && t.roundWins === 0 && game.round > 0, 'unlucky_hero');
            when(seat, full && p.total >= 975, 'so_close');
            when(seat, full && p.total === 995, 'lose_995');
          }
          if (!won) addStat(seat, { win_streak: 0 });
          cumulative(seat);
        });
        break;
      }
    }
  }
  return opened;
}
