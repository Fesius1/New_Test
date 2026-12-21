// Аккаунты: регистрация по логину и паролю, сессии в httpOnly-куке.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { users, sessions } from './db.js';
import { config, isAdminLogin } from './config.js';

const scrypt = promisify(crypto.scrypt);
export const COOKIE = 'sid';
const LOGIN_RE = /^[A-Za-zА-Яа-яЁё0-9_\- ]{3,20}$/;

export class AuthError extends Error {}
const fail = m => { throw new AuthError(m); };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [, salt, key] = String(stored).split('$');
  if (!salt || !key) return false;
  const actual = await scrypt(String(password), Buffer.from(salt, 'base64'), 64);
  return crypto.timingSafeEqual(actual, Buffer.from(key, 'base64'));
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 6) fail('Пароль — минимум 6 символов');
  if (password.length > 200) fail('Слишком длинный пароль');
}

function newSession(user) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.create(token, user.id);
  return token;
}

export async function register(login, password) {
  login = String(login || '').trim().replace(/\s+/g, ' ');
  if (!LOGIN_RE.test(login)) fail('Логин: 3–20 символов, буквы, цифры, пробел, _ или -');
  if (isAdminLogin(login) || /^god\s*eye$/i.test(login) || /^бот/i.test(login)) fail('Этот логин занят');
  checkPassword(password);
  if (users.byLogin(login)) fail('Этот логин занят');
  const user = users.create(login, await hashPassword(password));
  return { user, token: newSession(user) };
}

/** Регистрация через Telegram: без пароля (ставится случайный; свой можно задать через «Забыл пароль»). */
export async function registerTelegram(login) {
  return register(login, crypto.randomBytes(24).toString('base64url'));
}

/** Новый пароль после проверки кода из Telegram; прежние сессии закрываются. */
export async function resetPassword(user, password) {
  checkPassword(password);
  users.setPassword(user.id, await hashPassword(password));
  sessions.dropUser?.(user.id);
  return newSession(user);
}

/** Сессия без пароля — после проверенного входа через Telegram. */
export function sessionFor(user) {
  if (user.banned) fail('Аккаунт заблокирован');
  return newSession(user);
}

export async function login(loginName, password) {
  const user = users.byLogin(String(loginName || '').trim());
  if (!user || !(await verifyPassword(password, user.pass_hash))) fail('Неверный логин или пароль');
  if (user.banned) fail('Аккаунт заблокирован');
  return { user, token: newSession(user) };
}

/** Первая установка пароля администратора по одноразовому токену из окружения. */
export async function adminSetup(token, password) {
  const expected = config.adminSetupToken;
  const ok = expected && typeof token === 'string' && token.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  if (!ok) fail('Неверная ссылка установки');
  const loginName = config.adminLogins[0] || fail('Не задан логин администратора');
  if (users.byLogin(loginName)) fail('Пароль администратора уже установлен');
  checkPassword(password);
  const user = users.create(displayAdminLogin(), await hashPassword(password));
  return { user, token: newSession(user) };
}

const displayAdminLogin = () => (process.env.ADMIN_LOGINS || 'Fesius').split(',')[0].trim();

export function userFromToken(token) {
  const u = sessions.user(token);
  return u && !u.banned ? u : null;
}

export const logout = token => token && sessions.delete(token);

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, maxAgeDays = 365) {
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${token ? maxAgeDays * 86400 : 0}`];
  if (config.secureCookies) attrs.push('Secure');
  return attrs.join('; ');
}

export const isAdmin = user => !!user && isAdminLogin(user.login);

/** Ограничение подбора пароля: не больше 10 неудачных попыток с одного IP за 10 минут (удачные не считаются). */
const failures = new Map();
const WINDOW = 10 * 60e3;
const recent = ip => (failures.get(ip) || []).filter(t => Date.now() - t < WINDOW);
export function rateLimit(ip, limit = 10) {
  if (recent(ip).length >= limit) fail('Слишком много неудачных попыток, подождите 10 минут');
}
export function noteFailure(ip) {
  failures.set(ip, [...recent(ip), Date.now()]);
}
