// Служебные команды на сервере:
//   node server/cli.js set-password <логин>   — задать пароль (создаёт аккаунт, если его нет); пароль читается из stdin
import readline from 'node:readline/promises';
import { users } from './db.js';
import { hashPassword } from './auth.js';

const [cmd, login] = process.argv.slice(2);

if (cmd === 'set-password' && login) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const password = (await rl.question('Новый пароль: ')).trim();
  rl.close();
  if (password.length < 6) { console.error('Пароль — минимум 6 символов'); process.exit(1); }
  const hash = await hashPassword(password);
  const u = users.byLogin(login);
  if (u) users.setPassword(u.id, hash); else users.create(login, hash);
  console.log(u ? 'Пароль обновлён' : 'Аккаунт создан');
} else {
  console.log('Использование: node server/cli.js set-password <логин>');
  process.exit(1);
}
