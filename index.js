import 'dotenv/config';
import axios from 'axios';
import { getOrCreateUser, applyReferral, getUser } from './db.js';
import { handleImageFlow } from './flow-image.js';
import { getSession, setSession, clearSession } from './state.js';

const TOKEN = process.env.BOT_TOKEN;
const API = `https://tapi.bale.ai/bot${TOKEN}`;
const WEBAPP_URL = process.env.WEBAPP_URL || '';

async function api(method, payload, { timeout = 15000, retries = 3 } = {}) {
  for (let i = 0; i < retries; i++) {
    try {
      const { data } = await axios.post(`${API}/${method}`, payload, { timeout });
      return data.result;
    } catch (err) {
      const isLast = i === retries - 1;
      if (isLast) throw err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
}

function mainMenu() {
  return {
    inline_keyboard: [
      [{ text: '🖼 ساخت تصویر', callback_data: 'make_image' }],
      [{ text: '💬 چت با هوش مصنوعی', callback_data: 'chat_gpt' }],
      ...(WEBAPP_URL ? [[{ text: '🎮 بازی کلیک', web_app: { url: WEBAPP_URL } }]] : []),
      [
        { text: '💎 توکن‌های من', callback_data: 'my_tokens' },
        { text: '👥 دعوت دوستان', callback_data: 'referral' },
      ],
    ],
  };
}

async function sendMainMenu(chatId, user) {
  await api('sendMessage', {
    chat_id: chatId,
    text: `سلام ${user.name || 'کاربر'} 👋\n\n💎 توکن‌های شما: ${user.tokens}\n\nاز منوی زیر انتخاب کن:`,
    reply_markup: mainMenu(),
  });
}

async function handleStart(msg, startParam) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const isNew = !getUser(from.id);
  getOrCreateUser(from.id, from.first_name);

  // اعمال رفرال فقط برای کاربر جدید
  if (isNew && startParam) {
    const referrer = applyReferral(from.id, startParam);
    if (referrer) {
      await api('sendMessage', {
        chat_id: chatId,
        text: `🎁 با کد دعوت وارد شدی! ${Number(process.env.TOKENS_PER_REFERRAL) || 2} توکن رایگان بهت اضافه شد.`,
      });
    }
  }

  const freshUser = getOrCreateUser(from.id, from.first_name);
  await sendMainMenu(chatId, freshUser);
}

async function handleCallback(cb) {
  const chatId = cb.message.chat.id;
  const from = cb.from;
  const data = cb.data;

  // همیشه اول callback رو answer کن (قبل از هر پردازشی)
  await api('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});

  // اگه flow-image این callback رو هندل کنه، برگرده
  const handled = await handleImageFlow(api, { callback_query: cb });
  if (handled) return;

  const user = getOrCreateUser(from.id, from.first_name);

  if (data === 'my_tokens') {
    await api('sendMessage', {
      chat_id: chatId,
      text: `💎 توکن‌های باقی‌مانده: ${user.tokens}\n\nبرای دریافت توکن رایگان، دوستانت رو دعوت کن.`,
    });
    return;
  }

  if (data === 'referral') {
    const link = `https://ble.ir/sotoonbot?start=${user.ref_code}`;
    await api('sendMessage', {
      chat_id: chatId,
      text: `👥 لینک دعوت تو:\n${link}\n\nبه ازای هر نفری که با این لینک وارد بشه، ${Number(process.env.TOKENS_PER_REFERRAL) || 2} توکن رایگان می‌گیری.`,
    });
    return;
  }

  if (data === 'chat_gpt') {
    setSession(from.id, { step: 'chat:waiting' });
    await api('sendMessage', { chat_id: chatId, text: '💬 پیامت رو بنویس، GPT جواب می‌ده:' });
    return;
  }

  if (data === 'back_menu') {
    clearSession(from.id);
    await sendMainMenu(chatId, user);
    return;
  }
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const from = msg.from;
  const user = getOrCreateUser(from.id, from.first_name);

  if (user.banned) {
    await api('sendMessage', { chat_id: chatId, text: '⛔ حساب شما مسدود شده است.' });
    return;
  }

  // /start با پارامتر رفرال
  if (msg.text?.startsWith('/start')) {
    const param = msg.text.split(' ')[1] || '';
    await handleStart(msg, param);
    return;
  }

  // چت با GPT
  const session = getSession(from.id);
  if (session.step === 'chat:waiting') {
    clearSession(from.id);
    const wait = await api('sendMessage', { chat_id: chatId, text: '⏳ در حال پردازش...' });
    try {
      const OpenAI = (await import('openai')).default;
      const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60_000 });
      console.log('[CHAT] calling GPT...');
      const res = await client.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [{ role: 'user', content: msg.text }],
        max_tokens: 500,
      });
      const answer = res.choices[0].message.content.trim();
      console.log('[CHAT] OK');
      await api('deleteMessage', { chat_id: chatId, message_id: wait.message_id }).catch(() => {});
      await api('sendMessage', { chat_id: chatId, text: answer });
    } catch (e) {
      console.error('[CHAT ERROR]', e.message, '|', e.cause?.message || '');
      await api('deleteMessage', { chat_id: chatId, message_id: wait.message_id }).catch(() => {});
      await api('sendMessage', { chat_id: chatId, text: `❌ خطا: ${e.message}` });
    }
    return;
  }

  // سعی می‌کنه flow-image هندل کنه
  const handled = await handleImageFlow(api, { message: msg });
  if (handled) return;

  // پیش‌فرض: منوی اصلی
  await sendMainMenu(chatId, user);
}

async function poll() {
  let offset = 0;
  console.log('Bot started ✓');

  while (true) {
    try {
      const updates = await api('getUpdates', { offset, timeout: 30 }, { timeout: 40000, retries: 1 });
      for (const update of updates) {
        offset = update.update_id + 1;
        if (update.message) handleMessage(update.message).catch((e) => console.error('msg error:', e.message));
        else if (update.callback_query) handleCallback(update.callback_query).catch((e) => console.error('cb error:', e.message));
      }
    } catch (err) {
      const detail = err.response?.data ? JSON.stringify(err.response.data) : err.message;
      console.error('poll error:', detail);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

poll();
